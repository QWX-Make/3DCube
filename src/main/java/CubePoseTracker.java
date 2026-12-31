import javafx.geometry.Point3D;
import javafx.scene.image.Image;
import javafx.scene.image.PixelWriter;
import javafx.scene.image.WritableImage;
import javafx.scene.paint.Color;
import nu.pattern.OpenCV;
import org.opencv.calib3d.Calib3d;
import org.opencv.core.Core;
import org.opencv.core.Mat;
import org.opencv.core.MatOfPoint;
import org.opencv.core.MatOfPoint2f;
import org.opencv.core.Point;
import org.opencv.core.Rect;
import org.opencv.core.RotatedRect;
import org.opencv.core.Scalar;
import org.opencv.core.Size;
import org.opencv.imgproc.Imgproc;
import org.opencv.video.BackgroundSubtractorMOG2;
import org.opencv.video.Video;
import org.opencv.videoio.VideoCapture;
import org.opencv.videoio.Videoio;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

/**
 * 离散朝向识别（24 态）：
 *   颜色分割 → 贴纸 → 聚类成面 → 3x3 网格校验 → 面中心色定面
 *   → 在 24 种立方体朝向里找"看到的三个面 + 相对位置"最匹配的那一个
 *   → 四元数平滑吸附
 *
 * 识别不到 ≥2 个面时回退到原来的「质心位置 → 俯仰/偏航」。
 * 输出接口与原版一致（轴角）。
 */
public final class CubePoseTracker {

    public interface Listener {
        void onPose(double angleDeg, Point3D axis, Image preview, String status);
    }

    private static final int CAPTURE_W = 640, CAPTURE_H = 480;
    private static final int PREVIEW_W = 160, PREVIEW_H = 120;
    private static final int PREVIEW_EVERY = 3;
    private static final double SMOOTH_ALPHA = 0.22;

    private static final double MAX_YAW_DEG = 50.0;
    private static final double MAX_PITCH_DEG = 38.0;
    private static final double DEADZONE = 0.08;
    private static final double MIN_AREA_RATE = 0.004;
    private static final double MIN_EXTENT = 0.30;
    private static final int BORDER_MARGIN = 3;

    // 色相段：覆盖 0~140 与 170~180（紫/品红区间留给背景）
    private static final int[][] COLOR_RANGES = {
            {0, 10}, {170, 180},
            {10, 22},
            {22, 38},
            {38, 90},
            {90, 140},
    };
    private static final int[] RANGE_TO_COLOR = {2, 2, 3, 1, 5, 4};
    // 最近色相参考（红/橙/黄/绿/蓝）
    private static final double[] REF_HUES = {0, 15, 30, 60, 110};
    private static final int[] REF_COLORS = {2, 3, 1, 5, 4};
    private static final int[] COLOR_TO_FACE = {0, 3, 4, 1, 2, 5};

    /** 面法向/中心：U R F D L B */
    private static final int[][] FACE_NORMALS = {
            {0, -1, 0}, {1, 0, 0}, {0, 0, -1}, {0, 1, 0}, {-1, 0, 0}, {0, 0, 1}
    };

    /** 24 种立方体朝向（旋转群） */
    private static final int[][][] CUBE_ROTS = buildRotations();

    private final Listener listener;

    private volatile int sMin = 50;
    private volatile int vMin = 60;
    private volatile int whiteSMax = 45;
    private volatile boolean showMask = false;
    private volatile boolean invert;
    private volatile boolean wantPreview = true;
    // 校准得到的 6 色参考 HSV（[颜色索引][h,s,v]）；null 表示未校准
    private volatile int[][] refHsv;
    // 点击锁定：只在点击位置附近识别（归一化坐标，<0 表示未锁定）
    private volatile double roiNx = -1, roiNy = -1;

    private Mat frame, hsv, ycrcb, skinMask, colored, tmp, whiteNear, mask, dilated, bgrView, hierarchy, thumb;
    private Mat gray, binary;
    private BackgroundSubtractorMOG2 bg;
    private Mat fgMask;
    private double lastMotionArea;
    // ONNX 检测器（存在性）；为空则退回色块判断
    private CubeDetector detector;
    private Mat hueTmp;
    private Mat kernelOpen, kernelClose, kernelBig;
    private final List<MatOfPoint> contours = new ArrayList<>();
    private final List<MatOfPoint> skinContours = new ArrayList<>();
    private int bestIdx = -1;
    private Point lastCentroid;
    private double lastNx, lastNy;
    private Point lockCentroid;
    private int lockLostFrames;
    private int challengerIdx = -1;
    private int challengerFrames;

    private final Object poseLock = new Object();
    private double[] qSmooth;
    private double[] qReference;

    private final List<Sticker> stickerBuf = new ArrayList<>();
    private final List<Point> blobCenters = new ArrayList<>();
    // 存在性迟滞状态
    private int presentStreak = 0, absentStreak = 0;
    private boolean cubePresent = false;
    // 上一帧白面四角（用于帧间角点匹配）
    private Point[] lastQuad;
    private String lastFaces = "";
    private String lastClusters = "";
    private Point lastCubePos;
    private int lastCubeFrame;
    private int frameCount;

    private volatile boolean running;
    private Thread worker;
    private long fpsStamp;
    private int fpsFrames, fps;

    public CubePoseTracker(Listener listener) {
        this.listener = listener;
    }

    // ---------------------------------------------------------------- 24 朝向

    private static int[][][] buildRotations() {
        int[][] rx = {{1, 0, 0}, {0, 0, -1}, {0, 1, 0}};
        int[][] ry = {{0, 0, 1}, {0, 1, 0}, {-1, 0, 0}};
        int[][] rz = {{0, -1, 0}, {1, 0, 0}, {0, 0, 1}};
        List<int[][]> list = new ArrayList<>();
        list.add(new int[][]{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}});
        int[][][] gens = {rx, ry, rz};
        for (int i = 0; i < list.size(); i++) {
            for (int[][] g : gens) {
                int[][] m = mul(g, list.get(i));
                if (!has(list, m)) list.add(m);
            }
        }
        return list.toArray(new int[0][][]);
    }

    private static int[][] mul(int[][] a, int[][] b) {
        int[][] r = new int[3][3];
        for (int i = 0; i < 3; i++)
            for (int j = 0; j < 3; j++)
                for (int k = 0; k < 3; k++)
                    r[i][j] += a[i][k] * b[k][j];
        return r;
    }

    private static boolean has(List<int[][]> list, int[][] m) {
        for (int[][] x : list) {
            boolean eq = true;
            for (int i = 0; i < 3 && eq; i++)
                for (int j = 0; j < 3; j++)
                    if (x[i][j] != m[i][j]) { eq = false; break; }
            if (eq) return true;
        }
        return false;
    }

    private static int[] apply(int[][] m, int[] v) {
        return new int[]{
                m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
                m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
                m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]
        };
    }

    // ---------------------------------------------------------------- 生命周期

    private void initNativeObjects() {
        frame = new Mat();
        hsv = new Mat();
        ycrcb = new Mat();
        skinMask = new Mat();
        colored = new Mat();
        tmp = new Mat();
        whiteNear = new Mat();
        mask = new Mat();
        dilated = new Mat();
        bgrView = new Mat();
        hierarchy = new Mat();
        thumb = new Mat();
        hueTmp = new Mat();
        gray = new Mat();
        binary = new Mat();
        fgMask = new Mat();
        bg = Video.createBackgroundSubtractorMOG2(300, 16, false);
        kernelOpen = Imgproc.getStructuringElement(Imgproc.MORPH_ELLIPSE, new Size(3, 3));
        kernelClose = Imgproc.getStructuringElement(Imgproc.MORPH_ELLIPSE, new Size(9, 9));
        kernelBig = Imgproc.getStructuringElement(Imgproc.MORPH_ELLIPSE, new Size(15, 15));
    }

    public void start() {
        if (running) return;
        resetSession();
        running = true;
        worker = new Thread(this::loop, "color-pose");
        worker.setDaemon(true);
        worker.start();
    }

    void resetSession() {
        synchronized (poseLock) {
            qSmooth = null;
            qReference = null;
        }
    }

    public void stop() {
        running = false;
        if (worker != null) {
            try { worker.join(1500); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
            worker = null;
        }
    }

    public void resetReference() {
        synchronized (poseLock) { qReference = qSmooth; }
    }

    public void setInvert(boolean invert) { this.invert = invert; }
    public void setWantPreview(boolean wantPreview) { this.wantPreview = wantPreview; }
    public void setSMin(int v) { sMin = v; }
    public void setVMin(int v) { vMin = v; }
    public void setWhiteSMax(int v) { whiteSMax = v; }
    public void setShowMask(boolean show) { showMask = show; }

    /** 下发校准得到的 6 色参考 HSV（null 恢复默认色相） */
    public void setProfile(int[][] hsv) { refHsv = hsv; }

    /** 加载 ONNX 检测模型；返回 null 表示成功，否则是失败原因 */
    public String loadDetector(String path) {
        if (path == null || path.isEmpty()) return "路径为空";
        detector = new CubeDetector();
        if (!detector.load(path)) {
            return detector.lastError() != null ? detector.lastError() : "未知错误";
        }
        return null;
    }

    /** 采样画面中心框（3/8~5/8）的参考 HSV，供校准时使用 */
    public int[] sampleCenterHsv() {
        if (frame == null || frame.empty()) return null;
        Mat local = new Mat();
        Imgproc.cvtColor(frame, local, Imgproc.COLOR_BGR2HSV);
        int w = frame.cols(), h = frame.rows();
        int side = (int) (Math.min(w, h) * 0.5);
        int x0 = (w - side) / 2, y0 = (h - side) / 2;
        int x1 = x0 + side, y1 = y0 + side;
        Mat roi = local.submat(y0, y1, x0, x1);
        List<Integer> hues = new ArrayList<>();
        long sumS = 0, sumV = 0, n = 0;
        for (int y = 0; y < roi.rows(); y += 2) {
            for (int x = 0; x < roi.cols(); x += 2) {
                double[] v = roi.get(y, x);
                if (v == null) continue;
                if (v[1] > 40) hues.add((int) v[0]);
                sumS += (long) v[1];
                sumV += (long) v[2];
                n++;
            }
        }
        roi.release();
        local.release();
        if (n == 0) return null;
        int medH = -1;
        if (!hues.isEmpty()) {
            java.util.Collections.sort(hues);
            medH = hues.get(hues.size() / 2);
        }
        return new int[]{medH, (int) (sumS / n), (int) (sumV / n)};
    }

    /** 在预览上点击的位置（归一化 0~1）作为锁定中心 */
    public void setRoi(double nx, double ny) { roiNx = nx; roiNy = ny; }

    public void clearRoi() { roiNx = -1; }

    private boolean inRoi(double x, double y) {
        if (roiNx < 0) return true;
        double rx = roiNx * frame.cols();
        double ry = roiNy * frame.rows();
        double r = 0.22 * frame.cols();
        return Math.hypot(x - rx, y - ry) <= r;
    }

    private void loop() {
        try {
            OpenCV.loadLocally();
        } catch (Throwable t) {
            publish(0, unit(), null, "OpenCV 本地库加载失败: " + t);
            running = false;
            return;
        }
        initNativeObjects();
        VideoCapture cap = openCamera();
        if (cap == null) {
            publish(0, unit(), null, "摄像头打不开：索引 0 被占用或没有设备");
            running = false;
            return;
        }
        try {
            while (running) {
                try {
                    if (!cap.read(frame) || frame.empty()) {
                        publish(0, unit(), null, "读不到帧");
                        sleepQuietly(40);
                        continue;
                    }
                    trackOne();
                    countFps();
                } catch (Throwable t) {
                    publish(0, unit(), null, "错误：" + t.getClass().getSimpleName() + ": " + t.getMessage());
                    running = false;
                    break;
                }
            }
        } finally {
            cap.release();
        }
    }

    private VideoCapture openCamera() {
        int[] backends = {Videoio.CAP_DSHOW, Videoio.CAP_MSMF};
        for (int backend : backends) {
            VideoCapture cap = new VideoCapture(0, backend);
            if (cap.isOpened()) {
                cap.set(Videoio.CAP_PROP_FRAME_WIDTH, CAPTURE_W);
                cap.set(Videoio.CAP_PROP_FRAME_HEIGHT, CAPTURE_H);
                return cap;
            }
            cap.release();
        }
        VideoCapture cap = new VideoCapture(0);
        return cap.isOpened() ? cap : null;
    }

    // ---------------------------------------------------------------- 每帧

    private void trackOne() {
        List<FaceObs> obs = detectFaces();   // 计算 gray/hsv

        boolean raw;
        int blobs = 0, groups = 0, boxBlobs = 0;
        String src;
        float detScore = 0;
        if (detector != null && detector.isLoaded()) {
            src = "模型";
            float[] det = detector.detect(frame, 0f);
            if (det != null) {
                detScore = det[4];
                Rect box = boxRect(det);
                boxBlobs = countBlobsInRect(box);
                boolean darkOk = boxDarkOk(box);
                raw = detScore >= 0.7f && boxBlobs >= 4 && darkOk;
                if (raw) {
                    roiNx = det[0] / frame.cols();
                    roiNy = det[1] / frame.rows();
                }
            } else {
                raw = false;
            }
        } else {
            src = "色块";
            blobs = countStickerBlobs();
            groups = faceGroupCount();
            raw = blobs >= 4 && groups >= 1 && groups <= 3;
        }

        // 迟滞：连续 3 帧 YES 才判存在，连续 5 帧 NO 才判消失
        if (raw) { presentStreak++; absentStreak = 0; }
        else { absentStreak++; presentStreak = 0; }
        if (!cubePresent && presentStreak >= 3) cubePresent = true;
        if (cubePresent && absentStreak >= 5) cubePresent = false;
        boolean present = cubePresent;

        int[] faceId = {-1};
        Point[] quad = null;
        if (present) {
            quad = findColorQuad(faceId);
            if (quad == null) {
                quad = findWhiteQuad();      // 内部已校验方形 + 暗点
                if (quad != null) faceId[0] = 0;
            }
        }

        boolean locked = false;
        if (present && quad != null) {
            double[] qQuad = poseFromQuad(quad, faceId[0]);
            if (qQuad != null) {
                updateQuats(qQuad);
                locked = true;
            }
        }

        if (!showMask) drawOverlay(frame);
        double[] rel = relativeQuat();

        String base;
        if (!present) base = "未检测到魔方";
        else if (locked) base = "姿态锁定";
        else base = "存在但未锁定";

        String extra = "模型".equals(src)
                ? " 分=" + String.format(Locale.ROOT, "%.2f", detScore) + " 块=" + boxBlobs
                : " 块=" + blobs + " 组=" + groups;
        String status = "存在=" + (present ? "YES" : "NO")
                + "  " + base
                + "  源=" + src + extra
                + " 面=" + (faceId[0] >= 0 ? "URFDLB".charAt(faceId[0]) : "-")
                + "  " + fps + "fps"
                + (invert ? "  [反向]" : "") + (showMask ? "  [掩膜]" : "");
        publish(angleOf(rel), axisOf(rel), wantPreviewAndFrame() ? previewImage() : null, status);
    }

    /** 数"贴纸级"小方块色块：小、近似方形、填充率高 */
    private int countStickerBlobs() {
        blobCenters.clear();
        Mat all = null;
        if (refHsv == null) {
            // 未校准：退回固定色相段
            for (int[] r : COLOR_RANGES) {
                Mat mask = new Mat();
                Core.inRange(hsv, new Scalar(r[0], sMin, vMin), new Scalar(r[1], 255, 255), mask);
                if (all == null) all = mask;
                else { Core.bitwise_or(all, mask, all); mask.release(); }
            }
        } else {
            for (int c = 0; c < 6; c++) {
                int[] r = refHsv[c];
                if (r == null) continue;
                Mat mask = new Mat();
                if (r[0] < 0) {
                    Core.inRange(hsv, new Scalar(0, 0, Math.max(0, r[2] - 100)), new Scalar(180, 90, 255), mask);
                } else {
                    int h0 = Math.max(0, r[0] - 18), h1 = Math.min(180, r[0] + 18);
                    int s0 = Math.max(0, r[1] - 70), v0 = Math.max(0, r[2] - 70);
                    Core.inRange(hsv, new Scalar(h0, s0, v0), new Scalar(h1, 255, 255), mask);
                }
                if (all == null) all = mask;
                else { Core.bitwise_or(all, mask, all); mask.release(); }
            }
        }
        if (all == null) return 0;
        Imgproc.morphologyEx(all, all, Imgproc.MORPH_OPEN, kernelOpen);
        // 腐蚀：把同色贴纸之间被掩膜连住的细缝断开
        Imgproc.erode(all, all, kernelOpen);

        List<MatOfPoint> cs = new ArrayList<>();
        Mat h2 = new Mat();
        Imgproc.findContours(all, cs, h2, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE);
        double W = frame.cols(), H = frame.rows();
        int count = 0;
        for (MatOfPoint c : cs) {
            double a = Imgproc.contourArea(c);
            if (a < 0.0002 * W * H || a > 0.03 * W * H) continue;
            RotatedRect rr = Imgproc.minAreaRect(new MatOfPoint2f(c.toArray()));
            double w = rr.size.width, h = rr.size.height;
            if (w < 6 || h < 6) continue;
            if (Math.min(w, h) / Math.max(w, h) < 0.4) continue;
            if (a / (w * h) < 0.4) continue;
            var mm = Imgproc.moments(c);
            if (mm.get_m00() > 0) {
                blobCenters.add(new Point(mm.get_m10() / mm.get_m00(), mm.get_m01() / mm.get_m00()));
            }
            count++;
        }
        all.release();
        return count;
    }

    /** 把贴纸块按空间聚成"面组"；一个魔方最多 3 组 */
    private int faceGroupCount() {
        int n = blobCenters.size();
        if (n == 0) return 0;
        double thr = 0.18 * Math.min(frame.cols(), frame.rows());
        boolean[] used = new boolean[n];
        int valid = 0;
        for (int i = 0; i < n; i++) {
            if (used[i]) continue;
            List<Integer> q = new ArrayList<>();
            q.add(i);
            used[i] = true;
            int cnt = 0;
            while (!q.isEmpty()) {
                int at = q.remove(q.size() - 1);
                cnt++;
                Point a = blobCenters.get(at);
                for (int j = 0; j < n; j++) {
                    if (used[j]) continue;
                    Point b = blobCenters.get(j);
                    if (Math.hypot(a.x - b.x, a.y - b.y) <= thr) {
                        used[j] = true;
                        q.add(j);
                    }
                }
            }
            if (cnt >= 4) valid++;
        }
        return valid;
    }

    /** 四边形内"黑缝"占比是否像魔方面（人脸/衣服没有规则黑缝） */
    private boolean quadHasGrid(Point[] q) {
        double minX = Double.MAX_VALUE, maxX = -Double.MAX_VALUE;
        double minY = Double.MAX_VALUE, maxY = -Double.MAX_VALUE;
        for (Point p : q) {
            minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
            minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
        }
        int x = (int) Math.max(0, minX), y = (int) Math.max(0, minY);
        int w = (int) Math.min(frame.cols() - x, maxX - minX);
        int h = (int) Math.min(frame.rows() - y, maxY - minY);
        if (w < 30 || h < 30) return false;
        Rect b = new Rect(x, y, w, h);
        Mat roi = gray.submat(b);
        Scalar mean = Core.mean(roi);
        Mat dark = new Mat();
        Imgproc.threshold(roi, dark, mean.val[0] - 30, 255, Imgproc.THRESH_BINARY_INV);
        double ratio = Core.countNonZero(dark) / (double) (w * h);
        roi.release();
        dark.release();
        return ratio >= 0.05 && ratio <= 0.55;
    }

    private static class Presence {
        boolean present;
        int samples;
        int distinct;
        double areaPct;
        double density;
    }

    /** 独立的存在性判断：画面里是否有一块"多颜色 + 密集"的区域 */
    private Presence checkPresence() {
        Presence p = new Presence();
        int step = 8;
        int W = frame.cols(), H = frame.rows();
        int[] colorCount = new int[6];
        int minX = W, maxX = 0, minY = H, maxY = 0;
        int total = 0;
        for (int y = step / 2; y < H; y += step) {
            for (int x = step / 2; x < W; x += step) {
                int c = classifyColor(x, y);
                if (c <= 0) continue; // 跳过白色/未分类
                colorCount[c]++;
                total++;
                minX = Math.min(minX, x); maxX = Math.max(maxX, x);
                minY = Math.min(minY, y); maxY = Math.max(maxY, y);
            }
        }
        p.samples = total;
        int distinct = 0;
        for (int c = 1; c < 6; c++) if (colorCount[c] >= 8) distinct++;
        p.distinct = distinct;
        if (total == 0) { p.present = false; return p; }
        double bboxArea = (double) (maxX - minX + step) * (maxY - minY + step);
        p.density = total * (double) (step * step) / bboxArea;
        p.areaPct = 100.0 * total * step * step / (W * H);
        p.present = total >= 120 && distinct >= 2 && p.density >= 0.30;
        return p;
    }

    /** 检测框外扩 20% 后的 ROI */
    private Rect boxRect(float[] det) {
        int bw = (int) (det[2] * 1.2f), bh = (int) (det[3] * 1.2f);
        int bx = (int) (det[0] - bw / 2f), by = (int) (det[1] - bh / 2f);
        bx = Math.max(0, bx);
        by = Math.max(0, by);
        bw = Math.min(frame.cols() - bx, Math.max(24, bw));
        bh = Math.min(frame.rows() - by, Math.max(24, bh));
        return new Rect(bx, by, bw, bh);
    }

    /** ROI 内暗缝占比是否像魔方面 */
    private boolean boxDarkOk(Rect roi) {
        if (roi == null || roi.width < 24 || roi.height < 24) return false;
        Mat g = gray.submat(roi);
        Scalar mean = Core.mean(g);
        Mat dark = new Mat();
        Imgproc.threshold(g, dark, mean.val[0] - 30, 255, Imgproc.THRESH_BINARY_INV);
        double ratio = Core.countNonZero(dark) / (double) (roi.width * roi.height);
        g.release();
        dark.release();
        return ratio >= 0.03 && ratio <= 0.55;
    }

    /** ROI 内"贴纸级"小方块数量 */
    private int countBlobsInRect(Rect roi) {
        if (roi == null || roi.width < 24 || roi.height < 24) return 0;
        Mat hsvRoi = hsv.submat(roi);
        Mat all = null;
        if (refHsv == null) {
            for (int[] r : COLOR_RANGES) {
                Mat mask = new Mat();
                Core.inRange(hsvRoi, new Scalar(r[0], sMin, vMin), new Scalar(r[1], 255, 255), mask);
                if (all == null) all = mask;
                else { Core.bitwise_or(all, mask, all); mask.release(); }
            }
        } else {
            for (int c = 0; c < 6; c++) {
                int[] r = refHsv[c];
                if (r == null) continue;
                Mat mask = new Mat();
                if (r[0] < 0) {
                    Core.inRange(hsvRoi, new Scalar(0, 0, Math.max(0, r[2] - 100)), new Scalar(180, 90, 255), mask);
                } else {
                    int h0 = Math.max(0, r[0] - 18), h1 = Math.min(180, r[0] + 18);
                    int s0 = Math.max(0, r[1] - 70), v0 = Math.max(0, r[2] - 70);
                    Core.inRange(hsvRoi, new Scalar(h0, s0, v0), new Scalar(h1, 255, 255), mask);
                }
                if (all == null) all = mask;
                else { Core.bitwise_or(all, mask, all); mask.release(); }
            }
        }
        if (all == null) return 0;
        Imgproc.morphologyEx(all, all, Imgproc.MORPH_OPEN, kernelOpen);
        Imgproc.erode(all, all, kernelOpen);
        List<MatOfPoint> cs = new ArrayList<>();
        Mat h2 = new Mat();
        Imgproc.findContours(all, cs, h2, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE);
        double W = roi.width, H = roi.height;
        int count = 0;
        for (MatOfPoint c : cs) {
            double a = Imgproc.contourArea(c);
            if (a < 0.0002 * W * H || a > 0.10 * W * H) continue;
            RotatedRect rr = Imgproc.minAreaRect(new MatOfPoint2f(c.toArray()));
            double w = rr.size.width, h = rr.size.height;
            if (w < 6 || h < 6) continue;
            if (Math.min(w, h) / Math.max(w, h) < 0.4) continue;
            if (a / (w * h) < 0.4) continue;
            count++;
        }
        all.release();
        return count;
    }

    /** Step 1：自适应阈值 → 亮块（贴纸比黑缝亮），与颜色、整体明暗无关 */
    private void detectBright() {
        Imgproc.cvtColor(frame, gray, Imgproc.COLOR_BGR2GRAY);
        Imgproc.GaussianBlur(gray, gray, new Size(3, 3), 0);
        // 自适应阈值：每个像素和它周围的局部均值比，只保留"比周围亮"的部分
        Imgproc.adaptiveThreshold(gray, binary, 255,
                Imgproc.ADAPTIVE_THRESH_GAUSSIAN_C, Imgproc.THRESH_BINARY, 31, 8);
        Imgproc.morphologyEx(binary, binary, Imgproc.MORPH_OPEN, kernelOpen);
        Imgproc.morphologyEx(binary, binary, Imgproc.MORPH_CLOSE, kernelClose);

        stickerBuf.clear();
        contours.clear();
        Imgproc.findContours(binary, contours, hierarchy, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE);
        double minA = 0.0002 * frame.cols() * frame.rows();
        double maxA = 0.04 * frame.cols() * frame.rows();
        for (MatOfPoint c : contours) {
            double a = Imgproc.contourArea(c);
            if (a < minA || a > maxA) continue;
            RotatedRect rr = Imgproc.minAreaRect(new MatOfPoint2f(c.toArray()));
            double w = rr.size.width, h = rr.size.height;
            if (w < 8 || h < 8) continue;
            if (Math.max(w, h) / Math.min(w, h) > 2.0) continue;
            if (a / Math.max(1.0, w * h) < 0.45) continue;
            var m = Imgproc.moments(c);
            if (m.get_m00() == 0) continue;
            stickerBuf.add(new Sticker(m.get_m10() / m.get_m00(), m.get_m01() / m.get_m00(), -1, a));
        }
    }

    /** 聚类 + 3x3 网格校验，返回合格面的数量 */
    private int countFaces() {
        List<List<Sticker>> clusters = clusterFaces(stickerBuf);
        StringBuilder cs = new StringBuilder("[");
        int valid = 0;
        for (int i = 0; i < clusters.size(); i++) {
            if (i > 0) cs.append(',');
            cs.append(clusters.get(i).size());
            if (validFace(clusters.get(i))) valid++;
        }
        cs.append(']');
        lastClusters = cs.toString();
        return valid;
    }

    private void drawCentroidOverlay(Mat m) {
        for (Sticker s : stickerBuf) {
            Imgproc.circle(m, new Point(s.x, s.y), 3, new Scalar(0, 255, 0), -1);
        }
        if (lastCentroid != null) {
            Imgproc.circle(m, lastCentroid, 8, new Scalar(0, 0, 255), 2);
        }
    }

    // ---------------------------------------------------------------- 面观测

    private static class Sticker {
        final double x, y, area;
        final int color;
        Sticker(double x, double y, int color, double area) {
            this.x = x; this.y = y; this.color = color; this.area = area;
        }
    }

    private static class FaceObs {
        final int label;      // 面 ID：0=U 1=R 2=F 3=D 4=L 5=B
        final double x, y;    // 质心（像素）
        FaceObs(int label, double x, double y) {
            this.label = label; this.x = x; this.y = y;
        }
    }

    private List<FaceObs> detectFaces() {
        List<FaceObs> out = new ArrayList<>();

        // 1) HSV 只留给颜色分类
        Imgproc.cvtColor(frame, hsv, Imgproc.COLOR_BGR2HSV);
        // 2) 局部对比：C 取负 → 只保留"比周围均值亮"的像素（贴纸），均匀墙面/黑缝被压掉
        Imgproc.cvtColor(frame, gray, Imgproc.COLOR_BGR2GRAY);
        Imgproc.GaussianBlur(gray, gray, new Size(3, 3), 0);
        Imgproc.adaptiveThreshold(gray, binary, 255,
                Imgproc.ADAPTIVE_THRESH_GAUSSIAN_C, Imgproc.THRESH_BINARY, 31, -10);
        Imgproc.morphologyEx(binary, binary, Imgproc.MORPH_OPEN, kernelOpen);
        Imgproc.morphologyEx(binary, binary, Imgproc.MORPH_CLOSE, kernelClose);

        // 3) 亮块 → 贴纸（颜色用中心采样）
        stickerBuf.clear();
        collectStickers(binary, false);
        if (stickerBuf.size() < 5) return out;

        List<List<Sticker>> faces = clusterFaces(stickerBuf);
        StringBuilder cs = new StringBuilder("[");
        for (int i = 0; i < faces.size(); i++) {
            if (i > 0) cs.append(',');
            cs.append(faces.get(i).size());
        }
        cs.append(']');
        lastClusters = cs.toString();

        StringBuilder sb = new StringBuilder();
        for (List<Sticker> cluster : faces) {
            List<Sticker> cur = new ArrayList<>(cluster);
            // 一个簇里可能粘了多个面：反复找 3x3 网格并"摘出来"
            while (cur.size() >= 5) {
                List<Integer> grid = findGrid(cur);
                if (grid == null) break;
                List<Sticker> face = new ArrayList<>();
                for (int idx : grid) face.add(cur.get(idx));
                if (validFace(face)) {
                    int id = faceIdOf(face);
                    if (id >= 0) {
                        double cx = 0, cy = 0;
                        for (Sticker s : face) { cx += s.x; cy += s.y; }
                        cx /= face.size(); cy /= face.size();
                        out.add(new FaceObs(id, cx, cy));
                    }
                }
                java.util.Set<Integer> set = new java.util.HashSet<>(grid);
                List<Sticker> rest = new ArrayList<>();
                for (int k = 0; k < cur.size(); k++) if (!set.contains(k)) rest.add(cur.get(k));
                if (rest.size() == cur.size()) break;
                cur = rest;
            }
        }
        // 去重：同一面只留一个
        List<FaceObs> uniq = new ArrayList<>();
        for (FaceObs o : out) {
            boolean dup = false;
            for (FaceObs u : uniq) {
                if (u.label == o.label) { dup = true; break; }
            }
            if (!dup) uniq.add(o);
        }
        lastFaces = "";
        if (!uniq.isEmpty()) {
            StringBuilder b = new StringBuilder("(");
            for (int i = 0; i < uniq.size(); i++) {
                if (i > 0) b.append('/');
                b.append("URFDLB".charAt(uniq.get(i).label));
            }
            b.append(')');
            lastFaces = b.toString();
        }
        return uniq;
    }

    private void collectStickers(Mat src, boolean white) {
        contours.clear();
        Imgproc.findContours(src, contours, hierarchy, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE);
        double minA = 0.0004 * frame.cols() * frame.rows();
        double maxA = 0.08 * frame.cols() * frame.rows();
        for (MatOfPoint c : contours) {
            double a = Imgproc.contourArea(c);
            if (a < minA || a > maxA) continue;
            RotatedRect rr = Imgproc.minAreaRect(new MatOfPoint2f(c.toArray()));
            double w = rr.size.width, h = rr.size.height;
            if (w < 6 || h < 6) continue;
            if (Math.max(w, h) / Math.min(w, h) > 1.8) continue;
            if (a / Math.max(1.0, w * h) < 0.5) continue;

            var m = Imgproc.moments(c);
            if (m.get_m00() == 0) continue;
            double cx = m.get_m10() / m.get_m00();
            double cy = m.get_m01() / m.get_m00();
            if (!inRoi(cx, cy)) continue;
            int color = white ? 0 : classifyColor(cx, cy);
            if (color >= 0) stickerBuf.add(new Sticker(cx, cy, color, a));
        }
    }

    private int classifyColor(double cx, double cy) {
        int px = (int) Math.max(0, Math.min(hsv.cols() - 1, cx));
        int py = (int) Math.max(0, Math.min(hsv.rows() - 1, cy));
        double[] hsvv = hsv.get(py, px);
        if (hsvv == null) return -1;
        double h = hsvv[0], s = hsvv[1], v = hsvv[2];

        int[][] ref = refHsv;
        if (ref != null) {
            int best = -1;
            double bestD = Double.MAX_VALUE;
            for (int i = 0; i < ref.length && i < 6; i++) {
                if (ref[i] == null) continue;
                double dh = ref[i][0] < 0 ? 0 : hueDist(h, ref[i][0]);
                double ds = Math.abs(s - ref[i][1]);
                double dv = Math.abs(v - ref[i][2]);
                double d = dh * 1.0 + ds * 0.45 + dv * 0.20;
                if (d < bestD) { bestD = d; best = i; }
            }
            // 离所有参考色都太远 → 不是魔方颜色
            return bestD > 30 ? -1 : best;
        }

        if (s < whiteSMax && v > vMin) return 0;
        int best = -1;
        double bestD = 25;
        for (int i = 0; i < REF_HUES.length; i++) {
            double d = hueDist(h, REF_HUES[i]);
            if (d < bestD) { bestD = d; best = REF_COLORS[i]; }
        }
        return best;
    }

    private static double hueDist(double a, double b) {
        double d = Math.abs(a - b);
        return Math.min(d, 180 - d);
    }

    private List<List<Sticker>> clusterFaces(List<Sticker> list) {
        List<List<Sticker>> faces = new ArrayList<>();
        if (list.isEmpty()) return faces;
        double avg = 0;
        for (Sticker s : list) avg += Math.sqrt(s.area);
        avg /= list.size();
        double thr2 = Math.pow(avg * 2.4, 2);

        boolean[] used = new boolean[list.size()];
        for (int i = 0; i < list.size(); i++) {
            if (used[i]) continue;
            List<Sticker> face = new ArrayList<>();
            ArrayList<Integer> queue = new ArrayList<>();
            queue.add(i);
            used[i] = true;
            while (!queue.isEmpty()) {
                int at = queue.remove(queue.size() - 1);
                Sticker a = list.get(at);
                face.add(a);
                for (int j = 0; j < list.size(); j++) {
                    if (used[j]) continue;
                    Sticker b = list.get(j);
                    double dx = a.x - b.x, dy = a.y - b.y;
                    if (dx * dx + dy * dy <= thr2) { used[j] = true; queue.add(j); }
                }
            }
            if (face.size() >= 3) faces.add(face);
        }
        return faces;
    }

    private int faceIdOf(List<Sticker> face) {
        double cx = 0, cy = 0;
        for (Sticker s : face) { cx += s.x; cy += s.y; }
        cx /= face.size(); cy /= face.size();
        Sticker nearest = null;
        double best = Double.MAX_VALUE;
        for (Sticker s : face) {
            double d = (s.x - cx) * (s.x - cx) + (s.y - cy) * (s.y - cy);
            if (d < best) { best = d; nearest = s; }
        }
        if (nearest == null) return -1;
        return COLOR_TO_FACE[nearest.color];
    }

    /** 在一堆贴纸里找最像 3x3 网格的一组，返回下标；找不到返回 null */
    private List<Integer> findGrid(List<Sticker> pts) {
        int n = pts.size();
        if (n < 5) return null;
        double avg = 0;
        for (Sticker s : pts) avg += Math.sqrt(s.area);
        avg /= n;
        double dMin = avg * 0.7, dMax = avg * 1.8;

        List<Integer> best = null;
        for (int ai = 0; ai < n; ai++) {
            Sticker A = pts.get(ai);
            for (int bi = 0; bi < n; bi++) {
                if (bi == ai) continue;
                Sticker B = pts.get(bi);
                double abx = B.x - A.x, aby = B.y - A.y;
                double ab = Math.hypot(abx, aby);
                if (ab < dMin || ab > dMax) continue;
                for (int ci = 0; ci < n; ci++) {
                    if (ci == ai || ci == bi) continue;
                    Sticker C = pts.get(ci);
                    double acx = C.x - A.x, acy = C.y - A.y;
                    double ac = Math.hypot(acx, acy);
                    if (ac < dMin || ac > dMax) continue;
                    if (Math.abs((abx * acx + aby * acy) / (ab * ac)) > 0.4) continue;

                    double ux = abx / ab, uy = aby / ab;
                    double vx = acx / ac, vy = acy / ac;
                    List<Integer> inliers = new ArrayList<>();
                    boolean[] used = new boolean[9];
                    for (int k = 0; k < n; k++) {
                        Sticker p = pts.get(k);
                        double px = p.x - A.x, py = p.y - A.y;
                        double su = (px * ux + py * uy) / ab;
                        double sv = (px * vx + py * vy) / ac;
                        int iu = (int) Math.round(su);
                        int iv = (int) Math.round(sv);
                        if (iu < 0 || iu > 2 || iv < 0 || iv > 2) continue;
                        if (Math.abs(su - iu) > 0.3 || Math.abs(sv - iv) > 0.3) continue;
                        int cell = iv * 3 + iu;
                        if (used[cell]) continue;
                        used[cell] = true;
                        inliers.add(k);
                    }
                    if (best == null || inliers.size() > best.size()) best = inliers;
                }
            }
        }
        return (best != null && best.size() >= 5) ? best : null;
    }

    private boolean validFace(List<Sticker> face) {
        if (face.size() < 5) return false;
        double minX = Double.MAX_VALUE, maxX = -Double.MAX_VALUE;
        double minY = Double.MAX_VALUE, maxY = -Double.MAX_VALUE;
        for (Sticker s : face) {
            minX = Math.min(minX, s.x); maxX = Math.max(maxX, s.x);
            minY = Math.min(minY, s.y); maxY = Math.max(maxY, s.y);
        }
        double w = maxX - minX, h = maxY - minY;
        if (w < 14 || h < 14) return false;
        if (Math.min(w, h) / Math.max(w, h) < 0.40) return false;
        int m = 4;
        if (minX < m || minY < m || maxX > frame.cols() - m || maxY > frame.rows() - m) return false;
        if (w * h > 0.35 * frame.cols() * frame.rows()) return false;
        return isGridLike(face);
    }

    private boolean isGridLike(List<Sticker> face) {
        if (face.size() < 5) return false;
        List<Point> pts = new ArrayList<>();
        for (Sticker s : face) pts.add(new Point(s.x, s.y));
        MatOfPoint2f mp = new MatOfPoint2f();
        mp.fromList(pts);
        RotatedRect rr = Imgproc.minAreaRect(mp);
        double w = rr.size.width, h = rr.size.height;
        if (w < 12 || h < 12) return false;
        double angle = Math.toRadians(rr.angle);
        double ux = Math.cos(angle), uy = Math.sin(angle);
        double du = w / 2.0, dv = h / 2.0;
        if (du < 4 || dv < 4) return false;
        int snapped = 0;
        for (Point p : pts) {
            double dx = p.x - rr.center.x, dy = p.y - rr.center.y;
            double su = (dx * ux + dy * uy) / du;
            double sv = (-dx * uy + dy * ux) / dv;
            double eu = Math.abs(su - Math.round(su));
            double ev = Math.abs(sv - Math.round(sv));
            if (eu < 0.35 && ev < 0.35
                    && Math.abs(Math.round(su)) <= 1 && Math.abs(Math.round(sv)) <= 1) {
                snapped++;
            }
        }
        return snapped >= 5;
    }

    // ---------------------------------------------------------------- 24 态匹配

    /** 在 24 种朝向里找与"看到的三个面 + 相对位置"最匹配的那一个 */
    private int[][] bestRotation(List<FaceObs> obs) {
        if (obs.size() < 2) return null;
        int[][] best = null;
        double bestErr = Double.MAX_VALUE;

        for (int[][] R : CUBE_ROTS) {
            // 所有观测面必须朝向相机（法向的 z < 0）
            boolean ok = true;
            for (FaceObs o : obs) {
                int[] rn = apply(R, FACE_NORMALS[o.label]);
                if (rn[2] >= 0) { ok = false; break; }
            }
            if (!ok) continue;

            // 观测质心 vs 投影面中心（都归一化后比较）
            int n = obs.size();
            double mx = 0, my = 0, px = 0, py = 0;
            for (FaceObs o : obs) {
                mx += o.x; my += o.y;
                int[] rc = apply(R, FACE_NORMALS[o.label]);
                px += rc[0]; py += rc[1];
            }
            mx /= n; my /= n; px /= n; py /= n;

            double sDet = 0, sProj = 0;
            for (FaceObs o : obs) {
                double dx = o.x - mx, dy = o.y - my;
                sDet += dx * dx + dy * dy;
                int[] rc = apply(R, FACE_NORMALS[o.label]);
                double ex = rc[0] - px, ey = rc[1] - py;
                sProj += ex * ex + ey * ey;
            }
            sDet = Math.sqrt(sDet); sProj = Math.sqrt(sProj);
            if (sDet < 1e-6 || sProj < 1e-6) continue;

            double err = 0;
            for (FaceObs o : obs) {
                int[] rc = apply(R, FACE_NORMALS[o.label]);
                double dx = (o.x - mx) / sDet - (rc[0] - px) / sProj;
                double dy = (o.y - my) / sDet - (rc[1] - py) / sProj;
                err += dx * dx + dy * dy;
            }
            if (err < bestErr) { bestErr = err; best = R; }
        }
        return best;
    }

    /** 3x3 整数旋转矩阵 → 四元数 [w,x,y,z] */
    private static double[] matToQuat(int[][] m) {
        double trace = m[0][0] + m[1][1] + m[2][2];
        double w, x, y, z;
        if (trace > 0) {
            double s = Math.sqrt(trace + 1.0) * 2;
            w = 0.25 * s;
            x = (m[2][1] - m[1][2]) / s;
            y = (m[0][2] - m[2][0]) / s;
            z = (m[1][0] - m[0][1]) / s;
        } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
            double s = Math.sqrt(1.0 + m[0][0] - m[1][1] - m[2][2]) * 2;
            w = (m[2][1] - m[1][2]) / s;
            x = 0.25 * s;
            y = (m[0][1] + m[1][0]) / s;
            z = (m[0][2] + m[2][0]) / s;
        } else if (m[1][1] > m[2][2]) {
            double s = Math.sqrt(1.0 + m[1][1] - m[0][0] - m[2][2]) * 2;
            w = (m[0][2] - m[2][0]) / s;
            x = (m[0][1] + m[1][0]) / s;
            y = 0.25 * s;
            z = (m[1][2] + m[2][1]) / s;
        } else {
            double s = Math.sqrt(1.0 + m[2][2] - m[0][0] - m[1][1]) * 2;
            w = (m[1][0] - m[0][1]) / s;
            x = (m[0][2] + m[2][0]) / s;
            y = (m[1][2] + m[2][1]) / s;
            z = 0.25 * s;
        }
        return normalize(new double[]{w, x, y, z});
    }

    // ---------------------------------------------------------------- 回退：位置

    private boolean wantPreviewAndFrame() {
        return wantPreview && (fpsFrames % PREVIEW_EVERY == 0);
    }

    private void buildMask() {
        Imgproc.cvtColor(frame, hsv, Imgproc.COLOR_BGR2HSV);
        double s = sMin, v = vMin;
        int[] first = COLOR_RANGES[0];
        Core.inRange(hsv, new Scalar(first[0], s, v), new Scalar(first[1], 255, 255), colored);
        for (int i = 1; i < COLOR_RANGES.length; i++) {
            int[] r = COLOR_RANGES[i];
            Core.inRange(hsv, new Scalar(r[0], s, v), new Scalar(r[1], 255, 255), tmp);
            Core.bitwise_or(colored, tmp, colored);
        }
        Imgproc.cvtColor(frame, ycrcb, Imgproc.COLOR_BGR2YCrCb);
        Core.inRange(ycrcb, new Scalar(0, 133, 77), new Scalar(255, 173, 127), skinMask);
        skinContours.clear();
        Imgproc.findContours(skinMask, skinContours, hierarchy, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE);
        double skinLimit = 0.008 * frame.cols() * frame.rows();
        for (int i = 0; i < skinContours.size(); i++) {
            if (Imgproc.contourArea(skinContours.get(i)) > skinLimit) {
                Imgproc.drawContours(colored, skinContours, i, new Scalar(0), -1);
            }
        }
        Core.inRange(hsv, new Scalar(0, 0, v), new Scalar(180, whiteSMax, 255), tmp);
        Imgproc.dilate(colored, dilated, kernelBig);
        Core.bitwise_and(tmp, dilated, whiteNear);
        Core.bitwise_or(colored, whiteNear, mask);
        Imgproc.morphologyEx(mask, mask, Imgproc.MORPH_OPEN, kernelOpen);
        Imgproc.morphologyEx(mask, mask, Imgproc.MORPH_CLOSE, kernelClose);
    }

    /** Stage 1：取最大的一坨贴纸的加权中心（避免背景色块把中心拉跑），并做粘性防跳 */
    private Point stickerCentroid() {
        frameCount++;
        if (stickerBuf.size() < 3) return null;

        List<List<Sticker>> clusters = clusterFaces(stickerBuf);
        List<Sticker> best = null;
        for (List<Sticker> c : clusters) {
            if (best == null || c.size() > best.size()) best = c;
        }
        if (best == null || best.size() < 3) return null;

        double sx = 0, sy = 0, sw = 0;
        double minX = Double.MAX_VALUE, maxX = -Double.MAX_VALUE;
        double minY = Double.MAX_VALUE, maxY = -Double.MAX_VALUE;
        for (Sticker s : best) {
            sx += s.x * s.area;
            sy += s.y * s.area;
            sw += s.area;
            minX = Math.min(minX, s.x); maxX = Math.max(maxX, s.x);
            minY = Math.min(minY, s.y); maxY = Math.max(maxY, s.y);
        }
        if (sw <= 0) return null;
        double w = maxX - minX, h = maxY - minY;
        if (w < 16 || h < 16) return null;
        if (w * h > 0.6 * frame.cols() * frame.rows()) return null;

        Point c = new Point(sx / sw, sy / sw);
        // 粘性：单帧跳太远视为锁到背景，保持上一帧
        if (lastCubePos != null && frameCount - lastCubeFrame < 15) {
            double d = Math.hypot(c.x - lastCubePos.x, c.y - lastCubePos.y);
            if (d > 0.18 * Math.hypot(frame.cols(), frame.rows())) {
                return lastCubePos;
            }
        }
        lastCubePos = c;
        lastCubeFrame = frameCount;
        lastCentroid = c;
        // 锁定后 ROI 跟随魔方中心移动，避免移出锁定圈
        if (roiNx >= 0) {
            roiNx = c.x / frame.cols();
            roiNy = c.y / frame.rows();
        }
        return c;
    }

    /** 背景差分：取最大的运动轮廓质心（不依赖颜色） */
    private Point motionCentroid() {
        Imgproc.cvtColor(frame, gray, Imgproc.COLOR_BGR2GRAY);
        bg.apply(gray, fgMask);
        Imgproc.morphologyEx(fgMask, fgMask, Imgproc.MORPH_OPEN, kernelOpen);
        Imgproc.morphologyEx(fgMask, fgMask, Imgproc.MORPH_CLOSE, kernelBig);

        contours.clear();
        Imgproc.findContours(fgMask, contours, hierarchy, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE);
        double W = frame.cols(), H = frame.rows();
        double bestA = 0;
        Point best = null;
        for (MatOfPoint c : contours) {
            double a = Imgproc.contourArea(c);
            if (a < 0.002 * W * H || a > 0.5 * W * H) continue;
            var m = Imgproc.moments(c);
            if (m.get_m00() == 0) continue;
            double cx = m.get_m10() / m.get_m00();
            double cy = m.get_m01() / m.get_m00();
            if (!inRoi(cx, cy)) continue;
            if (a > bestA) { bestA = a; best = new Point(cx, cy); }
        }
        lastMotionArea = bestA;
        return best;
    }

    /** 白面 + 内部多个规整暗点 → 魔方定位锚点（只做定位，不做朝向） */
    /** 每个面的局部系（x,y,z 列向量）在魔方坐标系中的表示；面序：U R F D L B */
    private static final double[][][] FACE_FRAME = {
            {{1, 0, 0}, {0, 0, 1}, {0, -1, 0}},   // U
            {{0, 1, 0}, {0, 0, 1}, {1, 0, 0}},    // R
            {{1, 0, 0}, {0, 1, 0}, {0, 0, -1}},   // F
            {{1, 0, 0}, {0, 0, -1}, {0, 1, 0}},   // D
            {{0, 1, 0}, {0, 0, -1}, {-1, 0, 0}},  // L
            {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}     // B
    };

    /** 用校准颜色找最大可见面的四边形；faceOut[0] 返回面 ID */
    private Point[] findColorQuad(int[] faceOut) {
        if (refHsv == null) return null;
        Point[] best = null;
        double bestA = 0;
        int bestColor = -1;
        double W = frame.cols(), H = frame.rows();
        for (int c = 0; c < 6; c++) {
            int[] r = refHsv[c];
            if (r == null) continue;
            Mat mask = new Mat();
            if (r[0] < 0) {
                Core.inRange(hsv, new Scalar(0, 0, Math.max(0, r[2] - 100)), new Scalar(180, 90, 255), mask);
            } else {
                int h0 = Math.max(0, r[0] - 18), h1 = Math.min(180, r[0] + 18);
                int s0 = Math.max(0, r[1] - 70), v0 = Math.max(0, r[2] - 70);
                Core.inRange(hsv, new Scalar(h0, s0, v0), new Scalar(h1, 255, 255), mask);
            }
            Imgproc.morphologyEx(mask, mask, Imgproc.MORPH_CLOSE, kernelBig);
            List<MatOfPoint> cs = new ArrayList<>();
            Mat h2 = new Mat();
            Imgproc.findContours(mask, cs, h2, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE);
            for (MatOfPoint ct : cs) {
                double a = Imgproc.contourArea(ct);
                if (a < 0.004 * W * H || a > 0.20 * W * H) continue;
                MatOfPoint2f c2 = new MatOfPoint2f(ct.toArray());
                MatOfPoint2f approx = new MatOfPoint2f();
                Imgproc.approxPolyDP(c2, approx, 0.04 * Imgproc.arcLength(c2, true), true);
                if (approx.rows() != 4) continue;
                if (a > bestA) { bestA = a; best = approx.toArray(); bestColor = c; }
            }
            mask.release();
        }
        if (best == null) return null;
        sortQuad(best);
        faceOut[0] = COLOR_TO_FACE[bestColor];
        return best;
    }
    private Point[] findWhiteQuad() {
        Mat th = new Mat();
        Imgproc.threshold(gray, th, 0, 255, Imgproc.THRESH_BINARY | Imgproc.THRESH_OTSU);
        List<MatOfPoint> cs = new ArrayList<>();
        Mat h2 = new Mat();
        Imgproc.findContours(th, cs, h2, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE);
        double W = frame.cols(), H = frame.rows();
        Point[] best = null;
        double bestA = 0;
        for (MatOfPoint c : cs) {
            double a = Imgproc.contourArea(c);
            if (a < 0.004 * W * H || a > 0.20 * W * H) continue;
            MatOfPoint2f c2 = new MatOfPoint2f(c.toArray());
            MatOfPoint2f approx = new MatOfPoint2f();
            Imgproc.approxPolyDP(c2, approx, 0.04 * Imgproc.arcLength(c2, true), true);
            if (approx.rows() != 4) continue;
            if (a > bestA) { bestA = a; best = approx.toArray(); }
        }
        th.release();
        if (best != null) {
            // 角点顺序：首帧按角度，之后按与上一帧的最近邻（避免 90° 跳变）
            if (lastQuad != null && lastQuad.length == 4) {
                Point[] ordered = new Point[4];
                boolean[] used = new boolean[4];
                for (int i = 0; i < 4; i++) {
                    double bd = Double.MAX_VALUE;
                    int bi = -1;
                    for (int j = 0; j < 4; j++) {
                        if (used[j]) continue;
                        double dd = Math.hypot(best[j].x - lastQuad[i].x, best[j].y - lastQuad[i].y);
                        if (dd < bd) { bd = dd; bi = j; }
                    }
                    ordered[i] = best[bi];
                    used[bi] = true;
                }
                best = ordered;
            } else {
                sortQuad(best);
            }
            // 必须是近似方形
            double[] d = {
                    sideLen(best[0], best[1]), sideLen(best[1], best[2]),
                    sideLen(best[2], best[3]), sideLen(best[3], best[0])
            };
            double minD = Math.min(Math.min(d[0], d[1]), Math.min(d[2], d[3]));
            double maxD = Math.max(Math.max(d[0], d[1]), Math.max(d[2], d[3]));
            if (minD < 1 || maxD / minD > 2.5) return null;
            // 必须是"带暗点"的白面，否则是背景
            if (!quadHasDots(best)) return null;
            lastQuad = best;
        }
        return best;
    }

    private static double sideLen(Point a, Point b) {
        return Math.hypot(a.x - b.x, a.y - b.y);
    }

    /** 四边形内是否有 3 个以上规整暗点（白面特征） */
    private boolean quadHasDots(Point[] q) {
        double minX = Double.MAX_VALUE, maxX = -Double.MAX_VALUE;
        double minY = Double.MAX_VALUE, maxY = -Double.MAX_VALUE;
        for (Point p : q) {
            minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
            minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
        }
        int x = (int) Math.max(0, minX), y = (int) Math.max(0, minY);
        int w = (int) Math.min(frame.cols() - x, maxX - minX);
        int h = (int) Math.min(frame.rows() - y, maxY - minY);
        if (w < 30 || h < 30) return false;
        Rect b = new Rect(x, y, w, h);
        Mat roi = gray.submat(b);
        Scalar mean = Core.mean(roi);
        Mat dark = new Mat();
        Imgproc.threshold(roi, dark, mean.val[0] - 30, 255, Imgproc.THRESH_BINARY_INV);
        List<MatOfPoint> dots = new ArrayList<>();
        Mat h2 = new Mat();
        Imgproc.findContours(dark, dots, h2, Imgproc.RETR_LIST, Imgproc.CHAIN_APPROX_SIMPLE);
        int n = 0;
        for (MatOfPoint d : dots) {
            double da = Imgproc.contourArea(d);
            if (da < 0.003 * b.width * b.height || da > 0.08 * b.width * b.height) continue;
            n++;
        }
        roi.release();
        dark.release();
        return n >= 3;
    }

    private static void sortQuad(Point[] q) {
        double cx = 0, cy = 0;
        for (Point p : q) { cx += p.x; cy += p.y; }
        cx /= 4; cy /= 4;
        final double fx = cx, fy = cy;
        Arrays.sort(q, (a, b) -> Double.compare(
                Math.atan2(a.y - fy, a.x - fx),
                Math.atan2(b.y - fy, b.x - fx)));
    }

    /** 四边形 → 单应分解 → 旋转四元数（平面姿态，连续） */
    private double[] poseFromQuad(Point[] q) {
        return poseFromQuad(q, 0);
    }

    private double[] poseFromQuad(Point[] q, int faceId) {
        Point[] unit = {new Point(0, 0), new Point(1, 0), new Point(1, 1), new Point(0, 1)};

        MatOfPoint2f src = new MatOfPoint2f(unit);
        MatOfPoint2f dst = new MatOfPoint2f(q);
        Mat Hm = Calib3d.findHomography(src, dst);
        if (Hm == null || Hm.empty()) return null;

        double[] H = new double[9];
        for (int i = 0; i < 3; i++)
            for (int j = 0; j < 3; j++)
                H[i * 3 + j] = Hm.get(i, j)[0];

        double f = frame.cols() * 0.9;
        double cx = frame.cols() / 2.0, cy = frame.rows() / 2.0;
        double[] h1 = {H[0], H[3], H[6]};
        double[] h2 = {H[1], H[4], H[7]};
        double[] r1 = {(h1[0] - cx * h1[2]) / f, (h1[1] - cy * h1[2]) / f, h1[2]};
        double[] r2 = {(h2[0] - cx * h2[2]) / f, (h2[1] - cy * h2[2]) / f, h2[2]};
        double n = Math.sqrt(r1[0] * r1[0] + r1[1] * r1[1] + r1[2] * r1[2]);
        if (n < 1e-9) return null;
        for (int i = 0; i < 3; i++) { r1[i] /= n; r2[i] /= n; }

        double[] r3 = {
                r1[1] * r2[2] - r1[2] * r2[1],
                r1[2] * r2[0] - r1[0] * r2[2],
                r1[0] * r2[1] - r1[1] * r2[0]
        };
        r2[0] = r3[1] * r1[2] - r3[2] * r1[1];
        r2[1] = r3[2] * r1[0] - r3[0] * r1[2];
        r2[2] = r3[0] * r1[1] - r3[1] * r1[0];

        double[] Rq = {
                r1[0], r2[0], r3[0],
                r1[1], r2[1], r3[1],
                r1[2], r2[2], r3[2]
        };
        // 面坐标系 → 魔方坐标系：R_cube = R_quad * M^T
        double[][] M = FACE_FRAME[Math.max(0, Math.min(5, faceId))];
        double[] Rc = new double[9];
        for (int i = 0; i < 3; i++) {
            for (int j = 0; j < 3; j++) {
                double s = 0;
                for (int k = 0; k < 3; k++) s += Rq[i * 3 + k] * M[j][k];
                Rc[i * 3 + j] = s;
            }
        }
        return rotToQuat(Rc);
    }

    /** 3x3 double 旋转矩阵 → 四元数 */
    private static double[] rotToQuat(double[] m) {
        double trace = m[0] + m[4] + m[8];
        double w, x, y, z;
        if (trace > 0) {
            double s = Math.sqrt(trace + 1.0) * 2;
            w = 0.25 * s; x = (m[7] - m[5]) / s; y = (m[2] - m[6]) / s; z = (m[3] - m[1]) / s;
        } else if (m[0] > m[4] && m[0] > m[8]) {
            double s = Math.sqrt(1.0 + m[0] - m[4] - m[8]) * 2;
            w = (m[7] - m[5]) / s; x = 0.25 * s; y = (m[1] + m[3]) / s; z = (m[2] + m[6]) / s;
        } else if (m[4] > m[8]) {
            double s = Math.sqrt(1.0 + m[4] - m[0] - m[8]) * 2;
            w = (m[2] - m[6]) / s; x = (m[1] + m[3]) / s; y = 0.25 * s; z = (m[5] + m[7]) / s;
        } else {
            double s = Math.sqrt(1.0 + m[8] - m[0] - m[4]) * 2;
            w = (m[3] - m[1]) / s; x = (m[2] + m[6]) / s; y = (m[5] + m[7]) / s; z = 0.25 * s;
        }
        return normalize(new double[]{w, x, y, z});
    }

    private Point findDottedFace() {
        Mat th = new Mat();
        Imgproc.threshold(gray, th, 0, 255, Imgproc.THRESH_BINARY | Imgproc.THRESH_OTSU);
        List<MatOfPoint> cs = new ArrayList<>();
        Mat h2 = new Mat();
        Imgproc.findContours(th, cs, h2, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE);
        double W = frame.cols(), H = frame.rows();
        for (MatOfPoint c : cs) {
            double a = Imgproc.contourArea(c);
            if (a < 0.004 * W * H || a > 0.20 * W * H) continue;
            Rect b = Imgproc.boundingRect(c);
            if (b.width < 30 || b.height < 30) continue;
            if (a / (double) (b.width * b.height) < 0.55) continue; // 近似规整矩形
            if (Math.max(b.width, b.height) / (double) Math.min(b.width, b.height) > 1.8) continue;

            Mat roi = gray.submat(b);
            Scalar mean = Core.mean(roi);
            Mat dark = new Mat();
            Imgproc.threshold(roi, dark, mean.val[0] - 30, 255, Imgproc.THRESH_BINARY_INV);
            List<MatOfPoint> dots = new ArrayList<>();
            Imgproc.findContours(dark, dots, h2, Imgproc.RETR_LIST, Imgproc.CHAIN_APPROX_SIMPLE);
            int n = 0;
            for (MatOfPoint d : dots) {
                double da = Imgproc.contourArea(d);
                if (da < 0.003 * b.width * b.height || da > 0.08 * b.width * b.height) continue;
                n++;
            }
            roi.release();
            dark.release();
            th.release();
            if (n >= 4) {
                Point p = new Point(b.x + b.width / 2.0, b.y + b.height / 2.0);
                lastCentroid = p;
                return p;
            }
        }
        th.release();
        return null;
    }

    private Point findCubeCentroid() {
        contours.clear();
        bestIdx = -1;
        Imgproc.findContours(mask, contours, hierarchy, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE);
        int w = frame.cols(), h = frame.rows();
        double minArea = MIN_AREA_RATE * w * h;
        double cx = w / 2.0, cy = h / 2.0;
        double d2max = cx * cx + cy * cy;

        List<MatOfPoint> cands = new ArrayList<>();
        List<double[]> info = new ArrayList<>();
        for (MatOfPoint c : contours) {
            double a = Imgproc.contourArea(c);
            if (a < minArea) continue;
            if (a > 0.30 * w * h) continue;
            RotatedRect rr = Imgproc.minAreaRect(new MatOfPoint2f(c.toArray()));
            double extent = a / Math.max(1.0, rr.size.width * rr.size.height);
            if (extent < MIN_EXTENT) continue;
            Rect b = Imgproc.boundingRect(c);
            if (b.x <= BORDER_MARGIN || b.y <= BORDER_MARGIN
                    || b.x + b.width >= w - BORDER_MARGIN || b.y + b.height >= h - BORDER_MARGIN) continue;
            var m = Imgproc.moments(c);
            double mx = m.get_m10() / m.get_m00(), my = m.get_m01() / m.get_m00();
            int groups = hueGroupsOf(c);
            if (groups < 2) continue;
            double d2 = (mx - cx) * (mx - cx) + (my - cy) * (my - cy);
            double score = a * (1.0 + 0.5 * (groups - 1)) / (1.0 + 4.0 * d2 / d2max);
            cands.add(c);
            info.add(new double[]{mx, my, score, groups});
        }

        if (cands.isEmpty()) {
            lockLostFrames++;
            if (lockLostFrames > 5) {
                lockCentroid = null;
                challengerIdx = -1;
                challengerFrames = 0;
            }
            lastCentroid = null;
            return null;
        }
        lockLostFrames = 0;

        int pick;
        if (lockCentroid == null) {
            pick = argMaxScore(info);
        } else {
            int nearest = nearestTo(info, lockCentroid, w, h);
            int best = argMaxScore(info);
            if (nearest < 0) {
                pick = best;
                challengerIdx = -1;
                challengerFrames = 0;
            } else if (best != nearest && info.get(best)[2] > 1.5 * info.get(nearest)[2]) {
                if (best == challengerIdx) challengerFrames++;
                else {
                    challengerIdx = best;
                    challengerFrames = 1;
                }
                if (challengerFrames >= 8) {
                    pick = best;
                    challengerIdx = -1;
                    challengerFrames = 0;
                } else {
                    pick = nearest;
                }
            } else {
                challengerIdx = -1;
                challengerFrames = 0;
                pick = nearest;
            }
        }

        MatOfPoint chosen = cands.get(pick);
        var m = Imgproc.moments(chosen);
        lastCentroid = new Point(m.get_m10() / m.get_m00(), m.get_m01() / m.get_m00());
        lockCentroid = lastCentroid;
        bestIdx = contours.indexOf(chosen);
        return lastCentroid;
    }

    private static int argMaxScore(List<double[]> info) {
        int best = 0;
        for (int i = 1; i < info.size(); i++) {
            if (info.get(i)[2] > info.get(best)[2]) best = i;
        }
        return best;
    }

    private static int nearestTo(List<double[]> info, Point lock, int w, int h) {
        double cap = 0.3 * Math.hypot(w, h);
        int best = -1;
        double bd = cap;
        for (int i = 0; i < info.size(); i++) {
            double d = Math.hypot(info.get(i)[0] - lock.x, info.get(i)[1] - lock.y);
            if (d < bd) { bd = d; best = i; }
        }
        return best;
    }

    private int hueGroupsOf(MatOfPoint c) {
        Rect b = Imgproc.boundingRect(c);
        if (b.width < 4 || b.height < 4) return 0;
        Mat hsvRoi = hsv.submat(b.y, b.y + b.height, b.x, b.x + b.width);
        Mat wRoi = whiteNear.submat(b.y, b.y + b.height, b.x, b.x + b.width);
        double s = sMin, v = vMin;
        int groups = 0;
        for (int[] r : COLOR_RANGES) {
            Core.inRange(hsvRoi, new Scalar(r[0], s, v), new Scalar(r[1], 255, 255), hueTmp);
            if (Core.countNonZero(hueTmp) > 40) groups++;
        }
        if (Core.countNonZero(wRoi) > 40) groups++;
        hsvRoi.release();
        wRoi.release();
        return groups;
    }

    private double[] centroidToQuat(Point c, int w, int h) {
        double nx = (c.x - w / 2.0) / (w / 2.0);
        double ny = (c.y - h / 2.0) / (h / 2.0);
        lastNx = nx;
        lastNy = ny;
        double pitch = Math.toRadians(deadzone(ny) * MAX_PITCH_DEG);
        double yaw = Math.toRadians(deadzone(nx) * MAX_YAW_DEG);
        double[] qx = axisAngle(new double[]{1, 0, 0}, pitch);
        double[] qy = axisAngle(new double[]{0, 1, 0}, yaw);
        return quatMul(qy, qx);
    }

    private static double deadzone(double v) {
        if (Math.abs(v) < DEADZONE) return 0;
        return Math.signum(v) * (Math.abs(v) - DEADZONE) / (1 - DEADZONE);
    }

    private void drawOverlay(Mat m) {
        if (bestIdx >= 0 && bestIdx < contours.size()) {
            Imgproc.drawContours(m, contours, bestIdx, new Scalar(0, 255, 0), 2);
        }
        if (lastCentroid != null) {
            Imgproc.circle(m, lastCentroid, 6, new Scalar(0, 0, 255), -1);
        }
    }

    private int jumpCount = 0;

    void updateQuats(double[] qNow) {
        synchronized (poseLock) {
            if (qSmooth == null) {
                qSmooth = qNow;
                if (qReference == null) qReference = qNow;
                return;
            }
            // 固定低通 + 跳变闸：单帧 > 45° 要连续 3 帧才接受
            double dot = Math.abs(qSmooth[0] * qNow[0] + qSmooth[1] * qNow[1]
                    + qSmooth[2] * qNow[2] + qSmooth[3] * qNow[3]);
            double ang = Math.toDegrees(2 * Math.acos(Math.min(1.0, dot)));
            if (ang > 45) {
                if (++jumpCount < 3) return;
            }
            jumpCount = 0;
            qSmooth = nlerp(qSmooth, qNow, 0.18);
        }
    }

    double[] relativeQuat() {
        synchronized (poseLock) {
            if (qSmooth == null || qReference == null) return null;
            double[] rel = quatMul(qSmooth, conj(qReference));
            return invert ? conj(rel) : rel;
        }
    }

    private Image previewImage() {
        Mat src;
        if (showMask) {
            Imgproc.cvtColor(binary, bgrView, Imgproc.COLOR_GRAY2BGR);
            drawCentroidOverlay(bgrView);
            src = bgrView;
        } else {
            src = frame;
        }
        Imgproc.resize(src, thumb, new Size(PREVIEW_W, PREVIEW_H), 0, 0, Imgproc.INTER_AREA);
        WritableImage img = new WritableImage(PREVIEW_W, PREVIEW_H);
        PixelWriter pw = img.getPixelWriter();
        byte[] bgr = new byte[3];
        for (int y = 0; y < thumb.rows(); y++) {
            for (int x = 0; x < thumb.cols(); x++) {
                thumb.get(y, x, bgr);
                pw.setColor(x, y, Color.rgb(bgr[2] & 0xFF, bgr[1] & 0xFF, bgr[0] & 0xFF));
            }
        }
        return img;
    }

    private void countFps() {
        fpsFrames++;
        long now = System.currentTimeMillis();
        if (fpsStamp == 0) fpsStamp = now;
        if (now - fpsStamp >= 1000) {
            fps = fpsFrames;
            fpsFrames = 0;
            fpsStamp = now;
        }
    }

    private void publish(double angleDeg, Point3D axis, Image preview, String status) {
        listener.onPose(angleDeg, axis, preview, status);
    }

    private static void sleepQuietly(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }

    private static Point3D unit() {
        return new Point3D(1, 0, 0);
    }

    // ---------------------------------------------------------------- 四元数 / 轴角

    static double[] quatMul(double[] a, double[] b) {
        return new double[]{
                a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
                a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
                a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
                a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]};
    }

    static double[] conj(double[] q) {
        return new double[]{q[0], -q[1], -q[2], -q[3]};
    }

    static double[] nlerp(double[] a, double[] b, double t) {
        double dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
        double s = dot < 0 ? -1 : 1;
        double[] r = new double[4];
        for (int i = 0; i < 4; i++) r[i] = a[i] * (1 - t) + s * b[i] * t;
        return normalize(r);
    }

    private static double[] normalize(double[] q) {
        double n = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
        if (n < 1e-12) return new double[]{1, 0, 0, 0};
        return new double[]{q[0] / n, q[1] / n, q[2] / n, q[3] / n};
    }

    static double[] axisAngle(double[] axis, double rad) {
        double s = Math.sin(rad / 2);
        return new double[]{Math.cos(rad / 2), axis[0] * s, axis[1] * s, axis[2] * s};
    }

    private static double[] canonical(double[] q) {
        return q[0] < 0 ? conj(q) : q;
    }

    static double angleOf(double[] q) {
        if (q == null) return 0;
        double c = canonical(q)[0];
        return Math.toDegrees(2 * Math.acos(Math.max(-1, Math.min(1, c))));
    }

    static Point3D axisOf(double[] q) {
        if (q == null) return unit();
        double[] c = canonical(q);
        double s = Math.sqrt(Math.max(1e-12, 1 - c[0] * c[0]));
        return new Point3D(c[1] / s, c[2] / s, c[3] / s);
    }
}
