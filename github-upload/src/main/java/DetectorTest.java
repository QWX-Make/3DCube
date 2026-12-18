import org.opencv.core.CvType;
import org.opencv.core.Mat;
import org.opencv.core.Scalar;

import java.util.Arrays;

/** 命令行验证 ONNX 模型能否被加载与推理 */
public final class DetectorTest {
    public static void main(String[] args) throws Exception {
        nu.pattern.OpenCV.loadLocally();
        String path = args.length > 0 ? args[0] : "D:/cube-dataset/cube_world.onnx";
        CubeDetector d = new CubeDetector();
        boolean ok = d.load(path);
        System.out.println("load=" + ok);
        System.out.println("err=" + d.lastError());
        if (ok) {
            Mat m = new Mat(480, 640, CvType.CV_8UC3, new Scalar(0, 0, 0));
            float[] r = d.detect(m, 0.3f);
            System.out.println("detect=" + Arrays.toString(r));
        }
    }
}
