import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;
import org.opencv.core.Mat;
import org.opencv.core.Size;
import org.opencv.imgproc.Imgproc;

import java.nio.FloatBuffer;
import java.util.Collections;

/**
 * 魔方检测器：用 ONNX Runtime 加载 YOLO 系列 ONNX 模型。
 * 相比 OpenCV DNN，它支持 MatMul 等算子，YOLO-World 也能跑。
 *
 * 模型输出（YOLOv8/YOLO-World）：[1, 4+nc, 8400]，nc=1 时为 [1,5,8400]
 *   - 4 个框值：cx, cy, w, h（相对 640 输入图的像素）
 *   - 1 个置信度
 *
 * 用法：
 *   CubeDetector det = new CubeDetector();
 *   det.load("best.onnx");
 *   float[] r = det.detect(frame, 0.5f);   // {cx,cy,w,h,score}，无则 null
 */
public final class CubeDetector {

    private final int inputSize = 640;
    private final float[] chw = new float[3 * 640 * 640];

    private OrtEnvironment env;
    private OrtSession session;
    private String inputName;
    private String lastError;

    public boolean load(String onnxPath) {
        lastError = null;
        try {
            env = OrtEnvironment.getEnvironment();
            OrtSession.SessionOptions opts = new OrtSession.SessionOptions();
            opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
            session = env.createSession(onnxPath, opts);
            inputName = session.getInputNames().iterator().next();
            return true;
        } catch (Throwable t) {
            session = null;
            lastError = t.toString();
            if (lastError.length() > 400) lastError = lastError.substring(0, 400);
            return false;
        }
    }

    public String lastError() {
        return lastError;
    }

    public boolean isLoaded() {
        return session != null;
    }

    /**
     * @return {cx, cy, w, h, score} —— 原图坐标；没有超过阈值的检测返回 null
     */
    public float[] detect(Mat bgr, float scoreThreshold) {
        if (session == null || bgr == null || bgr.empty()) return null;
        try {
            // BGR → RGB → 640x640
            Mat rgb = new Mat();
            Imgproc.cvtColor(bgr, rgb, Imgproc.COLOR_BGR2RGB);
            Mat resized = new Mat();
            Imgproc.resize(rgb, resized, new Size(inputSize, inputSize));

            byte[] bytes = new byte[inputSize * inputSize * 3];
            resized.get(0, 0, bytes);
            int plane = inputSize * inputSize;
            for (int i = 0; i < plane; i++) {
                int b = i * 3;
                chw[i] = (bytes[b] & 0xFF) / 255f;              // R
                chw[plane + i] = (bytes[b + 1] & 0xFF) / 255f;  // G
                chw[2 * plane + i] = (bytes[b + 2] & 0xFF) / 255f; // B
            }
            rgb.release();
            resized.release();

            long[] shape = {1, 3, inputSize, inputSize};
            OnnxTensor input = OnnxTensor.createTensor(env, FloatBuffer.wrap(chw), shape);
            OrtSession.Result result = session.run(Collections.singletonMap(inputName, input));

            OnnxTensor out = (OnnxTensor) result.get(0);
            long[] os = out.getInfo().getShape();
            if (os.length != 3) return null;
            int rows = (int) os[1];
            int cols = (int) os[2];
            if (rows < 5) return null;

            FloatBuffer fb = out.getFloatBuffer();
            int bestIdx = -1;
            float bestScore = -1f;
            for (int i = 0; i < cols; i++) {
                float s = fb.get(4 * cols + i);
                if (s > bestScore) {
                    bestScore = s;
                    bestIdx = i;
                }
            }
            if (bestIdx < 0) {
                result.close();
                input.close();
                return null;
            }
            float cx = fb.get(bestIdx);
            float cy = fb.get(cols + bestIdx);
            float w = fb.get(2 * cols + bestIdx);
            float h = fb.get(3 * cols + bestIdx);

            result.close();
            input.close();

            float sx = bgr.cols() / (float) inputSize;
            float sy = bgr.rows() / (float) inputSize;
            return new float[]{cx * sx, cy * sy, w * sx, h * sy, bestScore};
        } catch (Throwable t) {
            lastError = t.toString();
            if (lastError.length() > 400) lastError = lastError.substring(0, 400);
            return null;
        }
    }
}
