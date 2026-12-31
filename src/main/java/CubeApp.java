import javafx.animation.KeyFrame;
import javafx.animation.KeyValue;
import javafx.animation.Timeline;
import javafx.application.Application;
import javafx.application.Platform;
import javafx.geometry.Insets;
import javafx.geometry.Point3D;
import javafx.geometry.Pos;
import javafx.scene.AmbientLight;
import javafx.scene.Group;
import javafx.scene.PerspectiveCamera;
import javafx.scene.PointLight;
import javafx.scene.Scene;
import javafx.scene.SceneAntialiasing;
import javafx.scene.SubScene;
import javafx.scene.control.Button;
import javafx.scene.control.ComboBox;
import javafx.scene.control.Label;
import javafx.scene.control.TextArea;
import javafx.scene.control.Slider;
import javafx.scene.control.ToggleButton;
import javafx.scene.image.Image;
import javafx.scene.image.ImageView;
import javafx.scene.image.PixelWriter;
import javafx.scene.image.WritableImage;
import javafx.scene.layout.BorderPane;
import javafx.scene.layout.GridPane;
import javafx.scene.layout.HBox;
import javafx.scene.layout.StackPane;
import javafx.scene.layout.VBox;
import javafx.scene.paint.Color;
import javafx.scene.paint.PhongMaterial;
import javafx.scene.canvas.Canvas;
import javafx.scene.canvas.GraphicsContext;
import javafx.scene.text.Font;
import javafx.scene.text.Text;
import javafx.scene.shape.Box;
import javafx.scene.shape.Rectangle;
import javafx.scene.transform.Rotate;
import javafx.scene.transform.Transform;
import javafx.stage.FileChooser;
import javafx.stage.Stage;
import javafx.util.Duration;
import min2phase.Search;
import min2phase.ABPathSolver;
import java.util.*;
import java.util.function.IntConsumer;
import cube.core.Cube3;
import cube.core.Move;
import cube.core.MoveCodec3;
import cube.solver.SolveRequest;
import cube.solver.SolveResult;
import cube.solver.SolverRegistry;
import cube.solver.threephase.EnumerationSolver3;
import cube.solver.threephase.PartialStateTarget3;

public class CubeApp extends Application {

    // 0 白  1 黄  2 红  3 橙  4 蓝  5 绿
    private final Color[] COLORS = {
            Color.web("#FFFFFF"), Color.web("#FFF200"), Color.web("#C41E3A"),
            Color.web("#FF4800"), Color.web("#0051BA"), Color.web("#009E60")
    };

    // 逻辑状态：54 个面块颜色（U R F D L B 顺序，与 min2phase 一致），求解与 2D 网格的唯一数据源
    private final Cube3 state = new Cube3();

    // A / B 双状态记录：用于弹窗里并排显示两个模型
    private int[] stateA = null;
    private int[] stateB = null;

    // B 约束编辑（点到群）：灰格=不确定，只在 B 约束编辑模式里允许
    private boolean bEditMode = false;
    private int[] bDraft = null;

    // 调色板：选中一种颜色，再点 2D 格子填色（0..5 六色 + 6 灰=不确定）
    private int paintColor = 0;
    private final Button[] paletteButtons = new Button[7];
    private VBox colorPanel;

    // 3D 场景
    private Group viewGroup;         // 外层：鼠标拖拽的整体视角旋转
    private Canvas arrowCanvas;      // 面操作箭头覆盖层
    private Group arrowGroup;        // （保留字段，不再使用 3D 箭头）
    private Group labelGroup;        // （保留字段）
    private Group root3D;            // 3D 根节点
    // 2D 箭头数据：{屏幕x, 屏幕y, 方向x, 方向y, 公式}
    private final java.util.List<Object[]> arrows2D = new java.util.ArrayList<>();
    private double centerX = Double.NaN, centerY = Double.NaN;
    private String centerFace = "F";
    private javafx.animation.PauseTransition centerPend;
    private double hoverX = -1, hoverY = -1;
    private Group cubeGroup;         // 内层：世界坐标，分层转动在这里发生
    private Cubie[][][] cubies = new Cubie[3][3][3]; // [x+1][y+1][z+1]

    // 2D 网格
    private final Rectangle[] cells2D = new Rectangle[54];
    private GridPane colorGrid;
    private BorderPane mainLayout;

    // 材质缓存：mats[0..5] = 六色贴纸，mats[6] = 黑色（内侧面）
    private PhongMaterial[] mats = new PhongMaterial[7];
    private PhongMaterial blackBodyMat;
    private PhongMaterial mirrorMat;

    private TextArea resultArea;

    // 视角旋转：初始显示 顶面(U) / 前面(F) / 右面(R)
    private static final double VIEW_INIT_X = 15, VIEW_INIT_Y = -15, VIEW_INIT_POSE = 0;
    private final Rotate rotateX = new Rotate(VIEW_INIT_X, Rotate.X_AXIS);
    private final Rotate rotateY = new Rotate(VIEW_INIT_Y, Rotate.Y_AXIS);
    private double anchorX, anchorY, anchorAngleX, anchorAngleY;

    // 摄像头跟随：实物姿态驱动的整体旋转，开启后接管鼠标拖拽
    private final Rotate poseRotate = new Rotate(0, Rotate.Y_AXIS);
    private CubePoseTracker poseTracker;
    private boolean poseMode = false;
    private ToggleButton camToggle;
    private ImageView camPreview;
    private Label camStatus;
    // 颜色校准
    private static final String[] COLOR_NAMES = {"白", "黄", "红", "橙", "蓝", "绿"};
    private final int[][] calibHsv = new int[6][3];
    private int calibStep = 0;
    private boolean calibrating = false;
    private boolean hasProfile = false;
    private Rectangle calibRect;
    private Label calibPrompt;

    // 转动控制
    private boolean animating = false;

    //模式：true=镜面魔方，false=常规魔方
    private boolean mirrorMode=false;

    // 已求得的还原步骤（供「演示」按钮播放）
    private List<String> solutionMoves = new ArrayList<>();

    // 语音引导演示：程序播报动作翻译，第 1 步自动执行，之后按回车键逐步还原
    private VoiceGuide voice;
    private Button playBtn;
    private Button stopDemoBtn;
    private Label voiceStatusLabel;
    private boolean demoActive = false;
    private int demoIndex = 0;
    private List<String> demoMoves = new ArrayList<>();
    private boolean awaitEnter = false; // 上一步已完成，等待回车键执行下一步
    // 演示场次号：语音队列里的延迟回调带着自己启动时的场次号，停止/重启后场次号变化，
    // 过期的"语音开口→转动"回调据此作废，防止停止后残留回调仍去转魔方
    private int demoRunId = 0;

    // 尺寸常量
    private static final double CUBIE_SIZE = 50;
    private static final double GAP = 2;
    private static final double SPACING = CUBIE_SIZE + GAP;
    private static final double STICKER_SIZE = CUBIE_SIZE - 6;
    private static final double STICKER_THICKNESS = 1.5;
    private static final double STICKER_OFFSET = CUBIE_SIZE / 2.0 + STICKER_THICKNESS / 2.0 + 0.5;
    // 每步转动时长（毫秒）：打乱和还原演示各自独立，按需调整
    private static final int SCRAMBLE_MS = 250;
    private static final int DEMO_MS = 750;

    /// 镜面魔方几何：三个轴的切割比例不同（δx:δy:δz = 1:3:5），总边长与普通魔方一致
    private static final double MIRROR_LENGTH = 3 * CUBIE_SIZE + 2 * GAP;
    private static final double[] MIRROR_DELTA = mirrorDelta();       // 每轴切割偏移
    private static final double[][] MIRROR_T = mirrorThicknesses();   // [axis][layer]
    private static final double[] MIRROR_ORIGIN = mirrorOrigin();     // 每轴核心中心偏移
    private static final double[][] MIRROR_OFF = mirrorOffsets();     // [axis][layer]

    // 轴常量
    private static final int AXIS_X = 0, AXIS_Y = 1, AXIS_Z = 2;
    // 局部方向（因每次转动后都会"烘焙"回轴对齐，局部方向 == 世界方向）
    private static final int[][] LOCAL_DIRS = {
            {1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}, {0, 0, 1}, {0, 0, -1}
    };

    /** 单个小方块 */
    private class Cubie {
        int x, y, z;
        int homeX, homeY, homeZ;
        Group node;
        Box body;
        Box[] stickers = new Box[6]; // 6 个局部面，内侧面涂黑
        //镜面 逻辑转动中心 位置相对偏移
        double sx,sy,sz,ox,oy,oz;
        // 朝向：局部坐标系到世界坐标系的旋转（3x3，元素 ±1/0），始终跟踪
        int[][] R = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}};
    }

    /** 三个轴的切割偏移比例：1 : 3 : 5（对应经典镜面魔方 / Bump Cube） */
    private static double[] mirrorDelta() {
        double base = MIRROR_LENGTH / 3.0;
        double[] ratio = {1.0, 3.0, 5.0};
        double[] d = new double[3];
        for (int a = 0; a < 3; a++) d[a] = base * 0.08 * ratio[a];
        return d;
    }
    /** 每个轴的三层厚度：[axis][layer]，layer 0 最薄、2 最厚 */
    private static double[][] mirrorThicknesses() {
        double base = MIRROR_LENGTH / 3.0;
        double[][] t = new double[3][3];
        for (int a = 0; a < 3; a++) {
            t[a][0] = base - MIRROR_DELTA[a];
            t[a][1] = base;
            t[a][2] = base + MIRROR_DELTA[a];
        }return t;
    }

    private static double[] mirrorOrigin() {
        double[] o = new double[3];
        for (int a = 0; a < 3; a++) {
            o[a] = -MIRROR_LENGTH / 2.0 + MIRROR_T[a][0] + MIRROR_T[a][1] / 2.0;
        }
        return o;
    }

    /** 每层可见柜体的中心相对"机构位置"的偏移：[axis][layer] */
    private static double[][] mirrorOffsets() {
        double[][] off = new double[3][3];
        for (int a = 0; a < 3; a++) {
            double acc = -MIRROR_LENGTH / 2.0;
            for (int i = 0; i < 3; i++) {
                double center = acc + MIRROR_T[a][i] / 2.0;
                double mech = MIRROR_ORIGIN[a] + (i - 1) * SPACING;
                off[a][i] = center - mech;
                acc += MIRROR_T[a][i];
            }
        }
        return off;
    }

    /**3D视角+按钮*/
    private String overlayToggleStyle(boolean selected){
        String bg=selected? "#D4AF37":"rgba(30,30,50,0.78)";
        String fg=selected? "#1A1A1A":"white";
        return "-fx-font-size: 13px; -fx-padding: 6 12; -fx-cursor: hand; " +
                "-fx-background-color: " + bg + "; -fx-text-fill: " + fg + "; -fx-background-radius: 6;";
    }

    @Override
    public void start(Stage primaryStage) {
        initMaterials();
        initSolvedColors();
        buildCube();

        PerspectiveCamera camera = new PerspectiveCamera(true);
        camera.setTranslateZ(-850);
        camera.setNearClip(0.1);
        camera.setFarClip(10000.0);

        PointLight mainLight = new PointLight(Color.web("#E8E8E8"));
        mainLight.setTranslateX(300);
        mainLight.setTranslateY(-300);
        mainLight.setTranslateZ(-300);

        PointLight fillLight = new PointLight(Color.web("#808080"));
        fillLight.setTranslateX(-300);
        fillLight.setTranslateY(300);
        fillLight.setTranslateZ(300);

        AmbientLight ambientLight = new AmbientLight(Color.web("#888888"));

        root3D = new Group(viewGroup, mainLight, fillLight, ambientLight);
        labelGroup = new Group();
        root3D.getChildren().add(labelGroup);

        SubScene subScene3D = new SubScene(root3D, 500, 650, true, SceneAntialiasing.BALANCED);
        subScene3D.setCamera(camera);
        subScene3D.setFill(Color.web("#1a1a2e"));

        subScene3D.setOnMousePressed(event -> {
            anchorX = event.getSceneX();
            anchorY = event.getSceneY();
            anchorAngleX = rotateX.getAngle();
            anchorAngleY = rotateY.getAngle();
        });
        subScene3D.setOnMouseDragged(event -> {
            // 上下也跟随拖动方向
            rotateX.setAngle(anchorAngleX + (event.getSceneY() - anchorY) * 0.5);
            // 左右跟随拖动方向：向左拖，模型左侧转向观察者
            rotateY.setAngle(anchorAngleY - (event.getSceneX() - anchorX) * 0.5);
        });

        // ---------------- 面操作箭头覆盖层 ----------------
        arrowCanvas = new Canvas(500, 650);
        arrowCanvas.setMouseTransparent(true);
        subScene3D.setOnMouseMoved(e -> {
            hoverX = e.getX();
            hoverY = e.getY();
            draw2D();
        });
        subScene3D.setOnMouseExited(e -> {
            hoverX = -1;
            hoverY = -1;
            draw2D();
        });
        subScene3D.setOnMouseClicked(e -> {
            double mx = e.getX(), my = e.getY();
            if (arrows2D.isEmpty()) updateArrows();
            // 取最近的箭头（80px 内都算命中，容忍投影误差）
            Object[] bestA = null;
            double bestDist = 36;
            for (Object[] a : arrows2D) {
                double dd = Math.hypot(mx - (Double) a[4], my - (Double) a[5]);
                if (dd < bestDist) {
                    bestDist = dd;
                    bestA = a;
                }
            }
            if (bestA != null) {
                turnToken((String) bestA[3]);
                e.consume();
                return;
            }
            if (!Double.isNaN(centerX) && Math.hypot(mx - centerX, my - centerY) < 30) {
                if (e.getClickCount() >= 2) {
                    if (centerPend != null) centerPend.stop();
                    turnToken(centerFace + "'");
                } else {
                    centerPend = new javafx.animation.PauseTransition(javafx.util.Duration.millis(220));
                    centerPend.setOnFinished(ev -> turnToken(centerFace));
                    centerPend.play();
                }
                e.consume();
            }
        });
        rotateX.angleProperty().addListener((o, a, b) -> javafx.application.Platform.runLater(this::updateArrows));
        rotateY.angleProperty().addListener((o, a, b) -> javafx.application.Platform.runLater(this::updateArrows));
        poseRotate.angleProperty().addListener((o, a, b) -> javafx.application.Platform.runLater(this::updateArrows));

        colorGrid = buildColorGrid();
        colorPanel = new VBox(4, buildPaletteRow(), colorGrid);
        colorPanel.setStyle("-fx-alignment: center;");
        resultArea = new TextArea();
        resultArea.setEditable(false);
        resultArea.setPrefHeight(50);
        resultArea.setPrefWidth(720);
        resultArea.setStyle("-fx-font-size: 16px; -fx-font-family: 'Consolas'; -fx-text-fill: #00FF00; -fx-control-inner-background: #1a1a2e;");
        resultArea.setPromptText("还原步骤将在这里显示...");
        // 语音引导状态行（合成 / 麦克风 / 识别提示）
        voiceStatusLabel = new Label("");
        voiceStatusLabel.setStyle("-fx-text-fill: #9ADFFF; -fx-font-size: 12px;");
        // 动作按钮
        Button scrambleBtn = new Button("打乱魔方");
        scrambleBtn.setStyle("-fx-font-size: 16px; -fx-background-color: #C41E3A; -fx-text-fill: white; -fx-padding: 10 24; -fx-cursor: hand;");
        scrambleBtn.setOnAction(e -> scramble());

        Button solveBtn = new Button("求解");
        solveBtn.setStyle("-fx-font-size: 16px; -fx-background-color: #0051BA; -fx-text-fill: white; -fx-padding: 10 24; -fx-cursor: hand;");
        solveBtn.setOnAction(e -> computeSolution());

        playBtn = new Button("演示");
        playBtn.setStyle("-fx-font-size: 16px; -fx-background-color: #7A3CBF; -fx-text-fill: white; -fx-padding: 10 24; -fx-cursor: hand;");
        playBtn.setOnAction(e -> {
            if (demoActive) onNextCommand();
            else startGuidedDemo();
        });

        stopDemoBtn = new Button("停止演示");
        stopDemoBtn.setStyle("-fx-font-size: 16px; -fx-background-color: #7F6A00; -fx-text-fill: white; -fx-padding: 10 24; -fx-cursor: hand;");
        stopDemoBtn.setDisable(true);
        stopDemoBtn.setOnAction(e -> stopGuidedDemo());

        Button resetBtn = new Button("一键复原");
        resetBtn.setStyle("-fx-font-size: 16px; -fx-background-color: #009E60; -fx-text-fill: white; -fx-padding: 10 24; -fx-cursor: hand;");
        resetBtn.setOnAction(e -> resetToSolved());

        ToggleButton mirrorToggle = new ToggleButton("镜面");
        mirrorToggle.setStyle(overlayToggleStyle(false));
        mirrorToggle.selectedProperty().addListener((obs, oldV, newV) -> {
            if (animating || demoActive) {
                mirrorToggle.setSelected(oldV);
                return;
            }
            mirrorMode = newV;
            mirrorToggle.setStyle(overlayToggleStyle(newV));
            recomputeAllGeometry();
            rebuildCubieVisuals();
            javafx.application.Platform.runLater(this::updateArrows);
            mainLayout.setCenter(mirrorMode ? null : colorPanel);
            resultArea.setText(mirrorMode
                    ? "已切换：镜面魔方\n" + mirrorLayerInfo()
                    : "已切换：普通魔方");
        });

        // 摄像头跟随面板（贴在 3D 视图右上角，镜面开关下方）
        camToggle = new ToggleButton("摄像头跟随");
        camToggle.setStyle(overlayToggleStyle(false));
        camToggle.setOnAction(e -> setPoseMode(camToggle.isSelected()));

        Button zeroBtn = new Button("以当前姿势置零");
        zeroBtn.setStyle("-fx-font-size: 13px; -fx-padding: 6 12; -fx-cursor: hand;");
        zeroBtn.setOnAction(e -> {
            if (poseTracker != null) poseTracker.resetReference();
            resultArea.setText("已把当前手持姿势设为零位。");
        });

        ToggleButton invertToggle = new ToggleButton("反向跟随");
        invertToggle.setStyle(overlayToggleStyle(false));
        invertToggle.setOnAction(e -> {
            if (poseTracker != null) poseTracker.setInvert(invertToggle.isSelected());
        });

        ToggleButton maskToggle = new ToggleButton("显示掩膜");
        maskToggle.setStyle(overlayToggleStyle(false));
        maskToggle.setOnAction(e -> {
            if (poseTracker != null) poseTracker.setShowMask(maskToggle.isSelected());
        });

        camPreview = new ImageView();
        camPreview.setFitWidth(200);
        camPreview.setPreserveRatio(true);
        // 点击预览锁定魔方位置（右键清除）
        camPreview.setOnMouseClicked(e -> {
            if (poseTracker == null) return;
            if (e.getButton() == javafx.scene.input.MouseButton.SECONDARY) {
                poseTracker.clearRoi();
                resultArea.setText("已清除锁定区域。");
                return;
            }
            double w = camPreview.getBoundsInLocal().getWidth();
            double h = camPreview.getBoundsInLocal().getHeight();
            if (w <= 0 || h <= 0) return;
            poseTracker.setRoi(e.getX() / w, e.getY() / h);
            resultArea.setText("已锁定：之后只识别点击位置附近的贴纸。");
        });

        // 校准辅助框 + 提示
        calibRect = new Rectangle(75, 75);
        calibRect.setFill(Color.TRANSPARENT);
        calibRect.setStroke(Color.web("#FF4040"));
        calibRect.setStrokeWidth(2);
        calibRect.setVisible(false);
        calibPrompt = new Label("");
        calibPrompt.setStyle("-fx-text-fill: #FFD24A; -fx-font-size: 12px; -fx-background-color: rgba(0,0,0,0.65); -fx-padding: 2 6;");
        calibPrompt.setVisible(false);
        StackPane previewStack = new StackPane(camPreview, calibRect, calibPrompt);
        StackPane.setAlignment(calibPrompt, Pos.TOP_CENTER);

        camStatus = new Label("摄像头未启动");
        camStatus.setStyle("-fx-text-fill: #9ADFFF; -fx-font-size: 12px;");

        ToggleButton calibToggle = new ToggleButton("颜色校准");
        calibToggle.setStyle(overlayToggleStyle(false));
        Button recordBtn = new Button("录入当前面");
        recordBtn.setStyle("-fx-font-size: 12px; -fx-padding: 4 10; -fx-cursor: hand;");
        ComboBox<String> slotBox = new ComboBox<>();
        slotBox.getItems().addAll("配置1", "配置2", "配置3");
        slotBox.getSelectionModel().select(0);
        slotBox.setOnAction(e -> {
            int slot = slotBox.getSelectionModel().getSelectedIndex();
            int[][] p = loadProfile(slot);
            if (p != null) {
                for (int i = 0; i < 6; i++) System.arraycopy(p[i], 0, calibHsv[i], 0, 3);
                hasProfile = true;
                if (poseTracker != null) poseTracker.setProfile(calibHsv);
                resultArea.setText("已加载配置" + (slot + 1) + "。");
            } else {
                resultArea.setText("配置" + (slot + 1) + " 还没有数据。");
            }
        });
        Button saveBtn = new Button("保存");
        saveBtn.setStyle("-fx-font-size: 12px; -fx-padding: 4 10; -fx-cursor: hand;");
        Button modelBtn = new Button("加载模型");
        modelBtn.setStyle("-fx-font-size: 12px; -fx-padding: 4 10; -fx-cursor: hand;");
        modelBtn.setOnAction(e -> {
            if (poseTracker == null) { resultArea.setText("请先开启「摄像头跟随」。"); return; }
            FileChooser fc = new FileChooser();
            fc.getExtensionFilters().add(new FileChooser.ExtensionFilter("ONNX 模型", "*.onnx"));
            java.io.File init = new java.io.File("D:/cube-dataset");
            if (init.exists()) fc.setInitialDirectory(init);
            java.io.File f = fc.showOpenDialog(null);
            if (f != null) {
                String err = poseTracker.loadDetector(f.getAbsolutePath());
                resultArea.setText(err == null
                        ? "检测模型已加载: " + f.getName()
                        : "模型加载失败: " + f.getName() + "\n" + err);
            }
        });
        HBox calibRow = new HBox(4, recordBtn, slotBox, saveBtn, modelBtn);

        calibToggle.setOnAction(e -> {
            calibrating = calibToggle.isSelected();
            calibRect.setVisible(calibrating);
            calibPrompt.setVisible(calibrating);
            if (calibrating) {
                calibStep = 0;
                calibPrompt.setText("请把【" + COLOR_NAMES[0] + "】面放入框内");
                resultArea.setText("颜色校准：依次把 6 个面放入红框，点「录入当前面」。");
            }
        });

        recordBtn.setOnAction(e -> {
            if (!calibrating) return;
            if (poseTracker == null) { resultArea.setText("请先开启「摄像头跟随」。"); return; }
            int[] hsv = poseTracker.sampleCenterHsv();
            if (hsv == null) { resultArea.setText("录入失败：没有画面。"); return; }
            System.arraycopy(hsv, 0, calibHsv[calibStep], 0, 3);
            resultArea.setText("已录入【" + COLOR_NAMES[calibStep] + "】：H=" + hsv[0] + " S=" + hsv[1] + " V=" + hsv[2]);
            if (calibStep < 5) {
                calibStep++;
                calibPrompt.setText("请把【" + COLOR_NAMES[calibStep] + "】面放入框内");
            } else {
                calibPrompt.setText("6 面已录入，点「保存」");
                resultArea.setText("6 个面已录入，点击「保存」写入配置。");
            }
        });

        saveBtn.setOnAction(e -> {
            int slot = slotBox.getSelectionModel().getSelectedIndex();
            saveProfile(slot, calibHsv);
            hasProfile = true;
            if (poseTracker != null) poseTracker.setProfile(calibHsv);
        });

        int lastSlot = 0;
        try {
            java.nio.file.Path lp = java.nio.file.Paths.get(lastSlotPath());
            if (java.nio.file.Files.exists(lp)) {
                lastSlot = Integer.parseInt(java.nio.file.Files.readAllLines(lp).get(0).trim());
            }
        } catch (Exception ignored) {}
        if (lastSlot < 0 || lastSlot > 2) lastSlot = 0;
        slotBox.getSelectionModel().select(lastSlot);
        int[][] saved = loadProfile(lastSlot);
        if (saved != null) {
            for (int i = 0; i < 6; i++) System.arraycopy(saved[i], 0, calibHsv[i], 0, 3);
            hasProfile = true;
        }

        VBox camPanel = new VBox(6, camToggle, zeroBtn, invertToggle, maskToggle,
                previewStack, calibToggle, calibRow, camStatus);
        camPanel.setPadding(new Insets(8));
        camPanel.setPrefWidth(300);
        camPanel.setStyle("-fx-background-color: #1a1a2e;");

        Button recordABtn = new Button("记录 A");
        Button recordBBtn = new Button("记录 B");
        Button editBBtn = new Button("编辑 B 约束");
        Button viewABBtn = new Button("A / B 对比");
        String abStyle = "-fx-font-size: 14px; -fx-background-color: #4E7E9A; -fx-text-fill: white; -fx-padding: 8 16; -fx-cursor: hand;";
        recordABtn.setStyle(abStyle);
        recordBBtn.setStyle(abStyle);
        editBBtn.setStyle(abStyle);
        viewABBtn.setStyle(abStyle);
        recordABtn.setOnAction(e -> recordState(true));
        recordBBtn.setOnAction(e -> recordState(false));
        editBBtn.setOnAction(e -> toggleBEditMode());
        viewABBtn.setOnAction(e -> showABDialog());

        HBox actionBar = new HBox(16, scrambleBtn, solveBtn, resetBtn, playBtn, stopDemoBtn,
                recordABtn, recordBBtn, editBBtn, viewABBtn);
        actionBar.setStyle("-fx-alignment: center;");

        // 手动分层转动按钮（顺时针 / 逆时针）
        HBox cwRow = new HBox(6);
        HBox ccwRow = new HBox(6);
        String[] cw = {"U", "R", "F", "D", "L", "B"};
        String[] ccw = {"U'", "R'", "F'", "D'", "L'", "B'"};
        for (String s : cw) cwRow.getChildren().add(makeMoveButton(s));
        for (String s : ccw) ccwRow.getChildren().add(makeMoveButton(s));
        cwRow.setStyle("-fx-alignment: center;");
        ccwRow.setStyle("-fx-alignment: center;");

        VBox manualBar = new VBox(4, cwRow, ccwRow);

        VBox bottomBar = new VBox(6, resultArea, voiceStatusLabel, actionBar, manualBar);
        bottomBar.setPadding(new Insets(15));
        bottomBar.setStyle("-fx-alignment: center; -fx-background-color: #2b2b2b;");

        // 3D 视图只叠「镜面」开关；摄像头面板放到右侧独立区域，不遮挡模型
        StackPane view3DStack = new StackPane(subScene3D, arrowCanvas, mirrorToggle);
        StackPane.setAlignment(mirrorToggle, Pos.TOP_RIGHT);
        StackPane.setMargin(mirrorToggle, new Insets(10));

        mainLayout = new BorderPane();
        mainLayout.setLeft(view3DStack);
        // 视觉同步模块已停用（现场演示不依赖摄像头）：右侧摄像头面板不再挂载，
        // camPanel 与 CubePoseTracker 相关代码全部保留，需要恢复时取消下一行注释即可。
        // mainLayout.setRight(camPanel);
        mainLayout.setCenter(colorPanel);
        mainLayout.setBottom(bottomBar);

        Scene scene = new Scene(mainLayout, 1240, 860);
        scene.setFill(Color.web("#121212"));

        // 语音引导演示的键盘控制：回车 = 执行下一步，Esc = 停止
        scene.setOnKeyPressed(e -> {
            if (!demoActive) return;
            if (e.getCode() == javafx.scene.input.KeyCode.ENTER) {
                onNextCommand();
                e.consume();
            } else if (e.getCode() == javafx.scene.input.KeyCode.ESCAPE) {
                stopGuidedDemo();
                e.consume();
            }
        });

        javafx.application.Platform.runLater(this::updateArrows);

        // 语音引导（离线 TTS + Vosk 指令识别）；后台预合成常用提示语，首次约需几十秒
        voice = new VoiceGuide(msg -> voiceStatusLabel.setText(msg));
        voice.setCommandListener(cmd -> {
            if ("next".equals(cmd)) onNextCommand();
            else if ("stop".equals(cmd)) stopGuidedDemo();
        });
        voice.prewarmAsync();

        primaryStage.setTitle("3D 魔方求解器（可切换模型）");
        primaryStage.setScene(scene);

        refreshAll();
        primaryStage.show();
    }

    // ---------------------------------------------------------------- 构建
    private void initMaterials() {
        for (int i = 0; i < 6; i++) mats[i] = makeStickerMaterial(COLORS[i]);
        mats[6] = makeStickerMaterial(Color.web("#1A1A1A")); // 内侧面 = 黑色
        blackBodyMat = new PhongMaterial(Color.web("#1A1A1A"));
        blackBodyMat.setSpecularColor(Color.web("#444444"));

        // 镜面魔方：磨砂质感（关掉高光 + 加深漫反射，避免亮面反光）
        mirrorMat = new PhongMaterial(Color.web("#4E7E9A"));
        mirrorMat.setSpecularColor(Color.BLACK); // 几乎无高光
        mirrorMat.setSpecularPower(1.0);
    }

    private PhongMaterial makeStickerMaterial(Color c) {
        PhongMaterial mat = new PhongMaterial();
        mat.setDiffuseColor(Color.BLACK);   // 关闭漫反射，避免光照冲淡本色
        mat.setSpecularColor(Color.BLACK);  // 关闭高光
        mat.setSelfIlluminationMap(makeSingleColorImage(c)); // 精确本色
        return mat;
    }

    private Image makeSingleColorImage(Color c) {
        WritableImage img = new WritableImage(1, 1);
        PixelWriter pw = img.getPixelWriter();
        pw.setColor(0, 0, c);
        return img;
    }

    private void buildCube() {
        cubeGroup = new Group();
        for (int x = -1; x <= 1; x++) {
            for (int y = -1; y <= 1; y++) {
                for (int z = -1; z <= 1; z++) {
                    if (x == 0 && y == 0 && z == 0) continue;

                    Cubie c = new Cubie();
                    c.x = x; c.y = y; c.z = z;
                    c.homeX = x; c.homeY = y; c.homeZ = z;
                    c.node = new Group();
                    initCubieGeometry(c);
                    addCubieVisuals(c);
                    setCubiePosition(c);
                    cubies[x + 1][y + 1][z + 1] = c;
                    cubeGroup.getChildren().add(c.node);
                }
            }
        }
        viewGroup = new Group(cubeGroup);
        viewGroup.getTransforms().addAll(rotateX, rotateY, poseRotate);
        // 箭头直接作为 3D 子节点，位置用面的真实 3D 坐标，天然跟随旋转
        arrowGroup = new Group();
        viewGroup.getChildren().add(arrowGroup);
    }


    /** 按当前模式与归属层，初始化可见柜体的尺寸/偏移 */
    private void initCubieGeometry(Cubie c) {
        if (mirrorMode) {
            double[] hs = {
                    MIRROR_T[0][c.homeX + 1] - GAP,
                    MIRROR_T[1][c.homeY + 1] - GAP,
                    MIRROR_T[2][c.homeZ + 1] - GAP
            };
            double[] ho = {
                    MIRROR_OFF[0][c.homeX + 1],
                    MIRROR_OFF[1][c.homeY + 1],
                    MIRROR_OFF[2][c.homeZ + 1]
            };
            // 世界尺寸 = 归属层尺寸按朝向置换
            double[] ws = new double[3];
            for (int a = 0; a < 3; a++) {
                for (int k = 0; k < 3; k++) {
                    if (c.R[a][k] != 0) ws[a] = hs[k];
                }
            }
            c.sx = ws[0]; c.sy = ws[1]; c.sz = ws[2];
            // 世界偏移 = R * 归属偏移
            c.ox = c.R[0][0] * ho[0] + c.R[0][1] * ho[1] + c.R[0][2] * ho[2];
            c.oy = c.R[1][0] * ho[0] + c.R[1][1] * ho[1] + c.R[1][2] * ho[2];
            c.oz = c.R[2][0] * ho[0] + c.R[2][1] * ho[1] + c.R[2][2] * ho[2];
        } else {
            c.sx = c.sy = c.sz = CUBIE_SIZE;
            c.ox = c.oy = c.oz = 0;
        }
    }

    /** 按当前模式为一个方块重建"本体 + 贴纸"（不改变位置） */
    private void addCubieVisuals(Cubie c) {
        c.node.getChildren().clear();
        if (mirrorMode) {
            // 镜面：可见柜体尺寸由归属层厚度决定，金色实体，无彩色贴纸
            Box body = new Box(c.sx, c.sy, c.sz);
            body.setTranslateX(c.ox);
            body.setTranslateY(c.oy);
            body.setTranslateZ(c.oz);
            body.setMaterial(mirrorMat);
            c.body = body;
            c.node.getChildren().add(body);
            for (int d = 0; d < 6; d++) c.stickers[d] = null;
        } else {
            // 普通：等大黑块 + 6 面彩贴纸
            Box body = new Box(CUBIE_SIZE, CUBIE_SIZE, CUBIE_SIZE);
            body.setMaterial(blackBodyMat);
            c.body=body;
            c.node.getChildren().add(body);
            for (int d = 0; d < 6; d++) {
                Box s = makeStickerBox(d);
                s.setMaterial(mats[6]); // 先涂黑，refreshAll 时按位置上色
                c.stickers[d] = s;
                c.node.getChildren().add(s);
            }
        }
    }
    /** 机构位置始终等距（旋转轴 = 模型中心），镜面效果由可见柜体偏移产生 */
    private void setCubiePosition(Cubie c) {
        double ox = mirrorMode ? MIRROR_ORIGIN[0] : 0;
        double oy = mirrorMode ? MIRROR_ORIGIN[1] : 0;
        double oz = mirrorMode ? MIRROR_ORIGIN[2] : 0;
        c.node.setTranslateX(ox + c.x * SPACING);
        c.node.setTranslateY(oy + c.y * SPACING);
        c.node.setTranslateZ(oz + c.z * SPACING);
    }

    /** 切换模式时重建所有方块的视觉（保留当前位置/排列） */
    private void rebuildCubieVisuals() {
        for (int x = -1; x <= 1; x++) {
            for (int y = -1; y <= 1; y++) {
                for (int z = -1; z <= 1; z++) {
                    Cubie c = cubies[x + 1][y + 1][z + 1];
                    if (c == null) continue;
                    addCubieVisuals(c);
                    setCubiePosition(c);
                }
            }
        }
        syncStickerColors();
    }

    /** 在局部方向 d 处创建一块薄贴纸 */
    private Box makeStickerBox(int d) {
        Box s = new Box(STICKER_SIZE, STICKER_SIZE, STICKER_THICKNESS);
        switch (d) {
            case 0: // +X
                s.setTranslateX(STICKER_OFFSET);
                s.getTransforms().add(new Rotate(90, Rotate.Y_AXIS));
                break;
            case 1: // -X
                s.setTranslateX(-STICKER_OFFSET);
                s.getTransforms().add(new Rotate(-90, Rotate.Y_AXIS));
                break;
            case 2: // +Y
                s.setTranslateY(STICKER_OFFSET);
                s.getTransforms().add(new Rotate(-90, Rotate.X_AXIS));
                break;
            case 3: // -Y
                s.setTranslateY(-STICKER_OFFSET);
                s.getTransforms().add(new Rotate(90, Rotate.X_AXIS));
                break;
            case 4: // +Z
                s.setTranslateZ(STICKER_OFFSET);
                break;
            default: // -Z
                s.setTranslateZ(-STICKER_OFFSET);
                break;
        }
        return s;
    }

    // ---------------------------------------------------------------- 状态同步

    /** 根据 state.colors() 给所有 3D 贴纸上色（内侧面涂黑） */
    private void syncStickerColors() {
        if(mirrorMode)return;
        for (int x = -1; x <= 1; x++) {
            for (int y = -1; y <= 1; y++) {
                for (int z = -1; z <= 1; z++) {
                    Cubie c = cubies[x + 1][y + 1][z + 1];
                    if (c == null) continue;
                    for (int d = 0; d < 6; d++) {
                        if(c==null)continue;
                        boolean exterior =
                                (d == 0 && x == 1) || (d == 1 && x == -1) ||
                                        (d == 2 && y == 1) || (d == 3 && y == -1) ||
                                        (d == 4 && z == 1) || (d == 5 && z == -1);
                        if (exterior) {
                            int[] dir = LOCAL_DIRS[d];
                            int idx = Cube3.faceletIndex(dir[0], dir[1], dir[2], x, y, z);
                            c.stickers[d].setMaterial(mats[state.colors()[idx]]);
                        } else {
                            c.stickers[d].setMaterial(mats[6]);
                        }
                    }
                }
            }
        }
    }

    private void refresh2D() {
        for (int i = 0; i < 54; i++) {
            if (cells2D[i] != null) cells2D[i].setFill(displayColor(displayColorAt(i)));
        }
    }

    private int displayColorAt(int i) {
        return bEditMode ? bDraft[i] : state.colors()[i];
    }

    private Color displayColor(int c) {
        return c == Cube3.UNKNOWN ? Color.web("#808080") : COLORS[c];
    }

    private void refreshAll() {
        refresh2D();
        syncStickerColors();
    }

    // ---------------------------------------------------------------- 转动核心

    private Button makeMoveButton(String label) {
        Button b = new Button(label);
        b.setStyle("-fx-font-size: 14px; -fx-padding: 6 10; -fx-cursor: hand;");
        b.setOnAction(e -> {
            if (demoActive) return;
            solutionMoves.clear(); // 手动转动改变了状态，旧解法作废
            playMoves(Collections.singletonList(label), DEMO_MS, () -> {});
        });
        return b;
    }

    private void playMoves(List<String> moves, int turnMs, Runnable onAllDone) {
        if (animating) return;
        if (moves == null || moves.isEmpty()) {
            onAllDone.run();
            return;
        }
        animating = true;
        playNext(moves, 0,turnMs, () -> {
            animating = false;
            onAllDone.run();
        });
    }

    private void playNext(List<String> moves, int i, int turnMs, Runnable onDone) {
        if (i >= moves.size()) {
            onDone.run();
            return;
        }
        String tok = moves.get(i);
        Move mv = MoveCodec3.INSTANCE.parse(tok);
        if (mv == null) { playNext(moves, i + 1, turnMs, onDone); return; }
        animateMove(mv, turnMs, () -> playNext(moves, i + 1, turnMs, onDone));
    }

    /** 动画：把某一层的 9 个方块绕轴旋转 angle 度，结束后烘焙回网格并同步状态 */
    private void animateMove(Move move, int turnMs, Runnable onDone) {
        int axis = move.axis();
        int angleDeg = move.quarterTurns() * 90;
        List<Cubie> layerCubies = new ArrayList<>();
        for (int x = -1; x <= 1; x++) {
            for (int y = -1; y <= 1; y++) {
                for (int z = -1; z <= 1; z++) {
                    Cubie c = cubies[x + 1][y + 1][z + 1];
                    if (c == null) continue;
                    boolean inLayer = move.includesLayer(Cube3.layerIndexOf(axis, x, y, z));
                    if (inLayer) layerCubies.add(c);
                }
            }
        }

        Group turnGroup = new Group();
        cubeGroup.getChildren().add(turnGroup);
        for (Cubie c : layerCubies) {
            cubeGroup.getChildren().remove(c.node);
            turnGroup.getChildren().add(c.node);
        }

        Point3D axisVec = (axis == AXIS_X) ? Rotate.X_AXIS : (axis == AXIS_Y) ? Rotate.Y_AXIS : Rotate.Z_AXIS;
        // 镜面模式：转动枢轴在小 3x3 核心中心（每轴偏移不同）；普通模式：模型中心
        double ox = mirrorMode ? MIRROR_ORIGIN[0] : 0;
        double oy = mirrorMode ? MIRROR_ORIGIN[1] : 0;
        double oz = mirrorMode ? MIRROR_ORIGIN[2] : 0;
        double px = (axis == AXIS_X) ? 0 : ox;
        double py = (axis == AXIS_Y) ? 0 : oy;
        double pz = (axis == AXIS_Z) ? 0 : oz;
        Rotate rot = new Rotate(0, px, py, pz, axisVec);
        turnGroup.getTransforms().add(rot);

        Timeline tl = new Timeline();
        tl.getKeyFrames().add(new KeyFrame(Duration.millis(turnMs), new KeyValue(rot.angleProperty(), angleDeg)));
        tl.setOnFinished(ev -> {
            // 1) 清除旧槽位
            for (Cubie c : layerCubies) {
                cubies[c.x + 1][c.y + 1][c.z + 1] = null;
            }
            // 2) 烘焙：方块回到网格、轴对齐，并写回数组新槽位
            for (Cubie c : layerCubies) {
                int[] np = Cube3.rotateVec(axis, angleDeg, c.x, c.y, c.z);
                c.x = np[0]; c.y = np[1]; c.z = np[2];
                cubies[c.x + 1][c.y + 1][c.z + 1] = c;

                turnGroup.getChildren().remove(c.node);
                cubeGroup.getChildren().add(c.node);
                setCubiePosition(c);
                rotateCubieGeometry(c, axis, angleDeg);
            }
            cubeGroup.getChildren().remove(turnGroup);

            state.apply(move);
            refreshAll();
            onDone.run();
        });
        tl.play();
    }
    /** 转动后，把可见柜体的尺寸/偏移一起旋转（并更新 Box 几何） */
    private void rotateCubieGeometry(Cubie c, int axis, int angleDeg) {
        updateOrientation(c, axis, angleDeg);
        initCubieGeometry(c);
        updateBodyGeometry(c);
    }
    /** 90° 整数倍旋转：柜体尺寸按轴置换 */
    /** 把一次转动复合到方块朝向上：R = M * R */
    private void updateOrientation(Cubie c, int axis, int angleDeg) {
        int[][] M = moveMatrix(axis, angleDeg);
        int[][] R = new int[3][3];
        for (int i = 0; i < 3; i++) {
            for (int j = 0; j < 3; j++) {
                int sum = 0;
                for (int k = 0; k < 3; k++) sum += M[i][k] * c.R[k][j];
                R[i][j] = sum;
            }
        }
        c.R = R;
    }
    /** 90° 整数倍旋转：偏移向量旋转 */
    /** 一次转动的 3x3 旋转矩阵 */
    private int[][] moveMatrix(int axis, int angleDeg) {
        int[][] M = new int[3][3];
        for (int k = 0; k < 3; k++) {
            int[] e = new int[3];
            e[k] = 1;
            int[] r = Cube3.rotateVec(axis, angleDeg, e[0], e[1], e[2]);
            M[0][k] = r[0];
            M[1][k] = r[1];
            M[2][k] = r[2];
        }
        return M;
    }

    /** 把当前尺寸/偏移写回 Box */
    private void updateBodyGeometry(Cubie c) {
        if (c.body == null) return;
        c.body.setWidth(c.sx);
        c.body.setHeight(c.sy);
        c.body.setDepth(c.sz);
        c.body.setTranslateX(c.ox);
        c.body.setTranslateY(c.oy);
        c.body.setTranslateZ(c.oz);
    }


    // ---------------------------------------------------------------- 打乱 / 求解 / 复原
    private void scramble() {
        if (animating || demoActive) return;
        if (bEditMode) { resultArea.setText("正在编辑 B 约束：请先点「记录 B」保存，或再次点「编辑 B 约束」退出。"); return; }
        solutionMoves.clear();
        String[] faces = {"U", "R", "F", "D", "L", "B"};
        List<String> moves = new ArrayList<>();
        Random rnd = new Random();
        int last = -1;
        for (int i = 0; i < 25; i++) {
            int f;
            do { f = rnd.nextInt(6); } while (f == last);
            last = f;
            int d = rnd.nextInt(3);
            moves.add(faces[f] + (d == 1 ? "'" : d == 2 ? "2" : ""));
        }
        resultArea.setText("打乱中...");
        playMoves(moves, SCRAMBLE_MS,() -> resultArea.setText("打乱完成，可点击「求解」计算步骤。"));
    }


    private void computeSolution() {
        if (animating || demoActive) return;
        if (bEditMode) { resultArea.setText("正在编辑 B 约束：请先点「记录 B」保存，或再次点「编辑 B 约束」退出。"); return; }
        SolveResult r;
        try {
            r = SolverRegistry.byId("min2phase-3x3").solve(new SolveRequest(state, 20));
        } catch (Exception ex) {
            resultArea.setText("算法报错: " + ex.getMessage());
            solutionMoves.clear();
            return;
        }
        if (!r.success) {
            resultArea.setText("求解失败！可能是填写的颜色不符合物理规律。");
            solutionMoves.clear();
            return;
        }
        if (r.moves.isEmpty()) {
            resultArea.setText("魔方已经是还原状态，无需转动！");
            solutionMoves.clear();
            return;
        }
        String sol = formatSolution(r.moves);
        solutionMoves = parseMoves(sol);
        // 求解后先合成前 5 步（逐句发布，很快可用）；其余等用户确认演示再后台补
        voice.prewarmSteps(solutionMoves, 0, Math.min(5, solutionMoves.size()));
        resultArea.setText("解法: " + sol + "\n（点击「演示」播放还原动画）");
    }

    /** Move 列表 → 与 min2phase 原来完全一致的字符串格式（U 后有双空格） */
    private static String formatSolution(java.util.List<Move> moves) {
        StringBuilder sb = new StringBuilder();
        for (Move m : moves) {
            String t = MoveCodec3.INSTANCE.format(m);
            if (t == null) continue;
            sb.append(t).append(' ');
            if (t.length() == 1) sb.append(' ');
        }
        return sb.toString();
    }

    /** 语音引导还原演示：语音只播教学内容（方向提示 + 每步公式翻译），
     *  操作提示（按回车键开始/执行下一步）只在状态栏用文字显示，不重复播报。
     *  回车启动后一步一提示、一回车；每步语音开口的同时开始转动动画。 */
    private void startGuidedDemo() {
        if (demoActive || animating) return;
        if (solutionMoves.isEmpty()) {
            resultArea.setText("请先点击「求解」得到还原步骤。");
            return;
        }
        demoActive = true;
        awaitEnter = false;
        demoIndex = 0;
        demoRunId++;
        demoMoves = new ArrayList<>(solutionMoves);
        // 用户已确认演示：后台补齐第 6 步之后的语音（与演示前几步同时进行）
        voice.prewarmSteps(demoMoves, 5, demoMoves.size());
        playBtn.setText("下一步（回车）");
        stopDemoBtn.setDisable(false);
        resultArea.setText("语音引导演示：共 " + demoMoves.size() + " 步。\n"
                + "请将蓝色面正对自己，同时保持白色面朝向上方。\n"
                + "准备好后按回车键开始演示，之后每步按回车键执行。");
        voiceStatusLabel.setText("请将蓝色面正对自己，保持白色面朝上。然后按回车键开始演示。");
        // 1.5 秒内把视角转回初始朝向：只动视角，不改方块状态
        animateViewToInitial(1500);
        voice.speak("开始还原演示。", "请将蓝色面正对自己，同时保持白色面朝向上方。");
        // 方向提示播完后才开放回车键，避免提示没说完就开始转动
        voice.speakThen(() -> javafx.application.Platform.runLater(() -> awaitEnter = true));
    }

    /** 把视角（rotateX / rotateY / poseRotate）在 ms 毫秒内平滑转回初始朝向，不动魔方状态 */
    private void animateViewToInitial(int ms) {
        boolean atInit = Math.abs(rotateX.getAngle() - VIEW_INIT_X) < 0.5
                && Math.abs(rotateY.getAngle() - VIEW_INIT_Y) < 0.5
                && (!poseMode || Math.abs(poseRotate.getAngle() - VIEW_INIT_POSE) < 0.5);
        if (atInit) return;
        javafx.animation.Timeline tl = new javafx.animation.Timeline(
                new javafx.animation.KeyFrame(javafx.util.Duration.millis(ms),
                        new javafx.animation.KeyValue(rotateX.angleProperty(), VIEW_INIT_X,
                                javafx.animation.Interpolator.EASE_BOTH),
                        new javafx.animation.KeyValue(rotateY.angleProperty(), VIEW_INIT_Y,
                                javafx.animation.Interpolator.EASE_BOTH),
                        new javafx.animation.KeyValue(poseRotate.angleProperty(), VIEW_INIT_POSE,
                                javafx.animation.Interpolator.EASE_BOTH)));
        tl.play();
    }

    /** 执行当前这一步：语音播报公式翻译，语音开口的同时播放转动动画（播报内容同步状态栏文字），
     *  转动完成后等待回车，回车提示只显示文字不播报 */
    private void runNextDemoStep() {
        if (!demoActive || animating) return;
        if (demoIndex >= demoMoves.size()) {
            finishGuidedDemo();
            return;
        }
        String tok = demoMoves.get(demoIndex);
        final int runId = demoRunId;
        final String stepPart = "第 " + (demoIndex + 1) + " 步，";
        final String movePart = VoiceGuide.moveToChinese(tok);
        final long speechMs = voice.durationMs(stepPart, movePart);
        // 有语音才做同步延迟；没有语音（未合成/合成失败）就直接转动，不再白等
        final boolean hasVoice = voice.hasVoice(stepPart, movePart);
        final long lead = hasVoice
                ? Math.max(0, speechMs - DEMO_MS + 300)
                : 0;
        final long t0 = System.currentTimeMillis();

        String desc = stepPart + movePart;
        resultArea.setText(desc + "（剩余 " + (demoMoves.size() - demoIndex) + " 步）");
        voiceStatusLabel.setText(desc);

        voice.speak(
                () -> javafx.application.Platform.runLater(() -> {
                    if (!demoActive || runId != demoRunId) return;
                    long openMs = System.currentTimeMillis() - t0;
                    voiceStatusLabel.setText(desc + "  [开口 " + openMs + "ms，延迟 " + lead + "ms]");
                    javafx.animation.PauseTransition pt =
                            new javafx.animation.PauseTransition(javafx.util.Duration.millis(lead));
                    pt.setOnFinished(ev -> {
                        if (!demoActive || runId != demoRunId) return;
                        playMoves(Collections.singletonList(tok), DEMO_MS, () -> {
                            demoIndex++;
                            if (!demoActive) return;
                            if (demoIndex >= demoMoves.size()) {
                                finishGuidedDemo();
                                return;
                            }
                            awaitEnter = true;
                            resultArea.setText("第 " + demoIndex + " 步完成。按回车键执行下一步（剩余 "
                                    + (demoMoves.size() - demoIndex) + " 步）。");
                            voiceStatusLabel.setText("第 " + demoIndex + " 步完成，按回车键执行下一步。");
                        });
                    });
                    pt.play();
                }),
                null,
                stepPart, movePart);
    }

    /** 回车键或「演示」按钮触发：仅当上一步完成、等待指令时有效 */
    private void onNextCommand() {
        if (!demoActive || animating || !awaitEnter) return;
        awaitEnter = false;
        runNextDemoStep();
    }

    private void finishGuidedDemo() {
        if (!demoActive) return;
        demoActive = false;
        awaitEnter = false;
        voice.stopListening();
        playBtn.setText("演示");
        stopDemoBtn.setDisable(true);
        voiceStatusLabel.setText("");
        solutionMoves.clear(); // 已还原，避免再次播放把魔方打乱
        resultArea.setText("还原完成！");
        voice.speak("还原完成，恭喜！");
    }

    /** 中途退出：已执行的步骤移除，未执行的保留，下次点「演示」可继续 */
    private void stopGuidedDemo() {
        if (!demoActive) return;
        demoActive = false;
        awaitEnter = false;
        demoRunId++; // 作废语音队列里还没触发的"开口→转动"回调，防止停止后仍去转魔方
        voice.stopListening();
        playBtn.setText("演示");
        stopDemoBtn.setDisable(true);
        voiceStatusLabel.setText("");
        int done = demoIndex + (animating ? 1 : 0); // 正在转的那一步必然播完，也算已执行
        solutionMoves = done < demoMoves.size()
                ? new ArrayList<>(demoMoves.subList(done, demoMoves.size()))
                : new ArrayList<>();
        resultArea.setText("演示已停止，已完成 " + done + " 步，剩余 " + solutionMoves.size()
                + " 步。下次点「演示」可继续。");
        voice.speak("演示已停止。");
    }

    private List<String> parseMoves(String s) {
        List<String> out = new ArrayList<>();
        if (s == null) return out;
        for (String tok : s.trim().split("\\s+")) {
            if (tok.isEmpty()) continue;
            char f = Character.toUpperCase(tok.charAt(0));
            if (f < 'A' || f > 'Z') continue;
            String mod = tok.substring(1);
            if (mod.equals("'") || mod.equals("3") || mod.equals("i")) out.add(f + "'");
            else if (mod.equals("2")) out.add(f + "2");
            else out.add(String.valueOf(f));
        }
        return out;
    }

    private void resetToSolved() {
        if (animating || demoActive) return;
        solutionMoves.clear();
        initSolvedColors();
        resetCubiesToHome();
        rebuildCubieVisuals();
        refreshAll();
        resultArea.setText("已复原为初始状态。");
    }

    /** 把方块放回 home，并按当前模式重置可见几何 */
    private void resetCubiesToHome() {
        // 收集所有方块
        List<Cubie> all = new ArrayList<>();
        for (int x = -1; x <= 1; x++)
            for (int y = -1; y <= 1; y++)
                for (int z = -1; z <= 1; z++)
                    if (cubies[x + 1][y + 1][z + 1] != null) all.add(cubies[x + 1][y + 1][z + 1]);
        // 清空数组
        for (int x = -1; x <= 1; x++)
            for (int y = -1; y <= 1; y++)
                for (int z = -1; z <= 1; z++)
                    cubies[x + 1][y + 1][z + 1] = null;
        // 放回 home
        for (Cubie c : all) {
            c.x = c.homeX; c.y = c.homeY; c.z = c.homeZ;
            c.R = new int[][]{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}};
            initCubieGeometry(c);
            cubies[c.x + 1][c.y + 1][c.z + 1] = c;
            setCubiePosition(c);
        }

        refreshAll();
        resultArea.setText("已复原为初始状态。");
    }

    /** 模式切换时：按当前朝向重算所有可见几何（不移动方块） */
    private void recomputeAllGeometry() {
        for (int x = -1; x <= 1; x++)
            for (int y = -1; y <= 1; y++)
                for (int z = -1; z <= 1; z++) {
                    Cubie c = cubies[x + 1][y + 1][z + 1];
                    if (c != null) initCubieGeometry(c);
                }
    }

    /** 初始化为已还原魔方：U白 R橙 F蓝 D黄 L红 B绿 */
    private void initSolvedColors() {
        state.setSolved();
    }

    // ---------------------------------------------------------------- 2D 网格

    // ======================= A / B 双状态记录与对比弹窗 =======================

    /** 把当前 state.colors() 记录到 A 或 B 槽位；在 B 约束编辑模式里「记录 B」保存带灰格的约束 */
    private void recordState(boolean isA) {
        if (isA) {
            if (bEditMode) {
                resultArea.setText("正在编辑 B 约束：A 必须是完整的常规状态，请先退出 B 约束编辑。");
                return;
            }
            stateA = state.colors().clone();
            resultArea.setText("已记录 A 状态（可点「A / B 对比」查看两个模型）\n"
                    + colorsToFacelet(stateA));
            return;
        }
        if (bEditMode) {
            String err = validateBConstraint(bDraft);
            if (err != null) {
                resultArea.setText("B 约束不合法：" + err);
                return;
            }
            stateB = bDraft.clone();
            bEditMode = false;
            bDraft = null;
            refresh2D();
            resultArea.setText("已记录 B 约束（灰=不确定）\n" + colorsToFacelet(stateB));
            return;
        }
        stateB = state.colors().clone();
        resultArea.setText("已记录 B 状态（可点「A / B 对比」查看两个模型）\n"
                + colorsToFacelet(stateB));
    }

    /** 进入 / 退出「B 约束编辑」：只有此模式下点击颜色才会出现灰色（6=不确定）。 */
    private void toggleBEditMode() {
        if (animating || demoActive) return;
        if (!bEditMode) {
            bEditMode = true;
            bDraft = (stateB != null ? stateB.clone() : state.colors().clone());
            resultArea.setText("编辑 B 约束：先在上方调色板选颜色（含 灰=不确定），再点击格子填色；点「记录 B」保存为约束。");
        } else {
            bEditMode = false;
            bDraft = null;
            resultArea.setText("已退出 B 约束编辑（未保存）。");
        }
        refresh2D();
    }

    /** B 约束合法性：中心不能灰；一块要么全确定要么全灰；颜色组合必须是真实块；不能重复 */
    private String validateBConstraint(int[] c) {
        int[] centers = {4, 13, 22, 31, 40, 49};
        int[] cls = new int[6];
        java.util.Arrays.fill(cls, -1);
        for (int f = 0; f < 6; f++) {
            int col = c[centers[f]];
            if (col == Cube3.UNKNOWN) return "中心块不能是灰色（中心色用来确定颜色命名）";
            if (col < 0 || col > 5 || cls[col] != -1) return "中心块颜色非法或重复";
            cls[col] = f;
        }
        for (int i = 0; i < 54; i++) {
            if (c[i] != Cube3.UNKNOWN && (c[i] < 0 || c[i] > 5 || cls[c[i]] == -1)) return "存在非法颜色";
        }
        boolean[] cdet = new boolean[8];
        for (int i = 0; i < 8; i++) {
            int unk = 0;
            for (int k = 0; k < 3; k++) if (c[min2phase.Util.cornerFacelet[i][k]] == Cube3.UNKNOWN) unk++;
            if (unk > 0 && unk < 3) return "角块 #" + i + " 只有部分格子灰色（请整块涂灰）";
            cdet[i] = unk == 0;
        }
        boolean[] edet = new boolean[12];
        for (int i = 0; i < 12; i++) {
            int unk = 0;
            for (int k = 0; k < 2; k++) if (c[min2phase.Util.edgeFacelet[i][k]] == Cube3.UNKNOWN) unk++;
            if (unk > 0 && unk < 2) return "棱块 #" + i + " 只有部分格子灰色（请整块涂灰）";
            edet[i] = unk == 0;
        }
        byte[] f = new byte[54];
        for (int i = 0; i < 54; i++) f[i] = (byte) (c[i] == Cube3.UNKNOWN ? 0 : cls[c[i]]);
        min2phase.CubieCube cc = new min2phase.CubieCube();
        min2phase.Util.toCubieCube(f, cc);
        boolean[] cs = new boolean[8];
        int nknown = 0;
        for (int i = 0; i < 8; i++) {
            if (!cdet[i]) continue;
            nknown++;
            int v = cc.ca[i] & 0xff, pp = v & 7, ori = (v >> 3) & 3;
            boolean ok = ori < 3;
            if (ok) for (int n = 0; n < 3; n++)
                if (f[min2phase.Util.cornerFacelet[i][(n + ori) % 3]] != min2phase.Util.cornerFacelet[pp][n] / 9) { ok = false; break; }
            if (!ok) return "角块 #" + i + " 的颜色组合不是真实存在的角块";
            if (cs[pp]) return "同一个角块在 B 里出现了两次";
            cs[pp] = true;
        }
        boolean[] es = new boolean[12];
        for (int i = 0; i < 12; i++) {
            if (!edet[i]) continue;
            nknown++;
            int v = cc.ea[i] & 0xff, pp = v >> 1, ori = v & 1;
            boolean ok = true;
            for (int n = 0; n < 2; n++)
                if (f[min2phase.Util.edgeFacelet[i][(n + ori) % 2]] != min2phase.Util.edgeFacelet[pp][n] / 9) { ok = false; break; }
            if (!ok) return "棱块 #" + i + " 的颜色组合不是真实存在的棱块";
            if (es[pp]) return "同一个棱块在 B 里出现了两次";
            es[pp] = true;
        }
        if (nknown == 0) return "至少要确定一块（不能全是灰色）";
        return null;
    }

    /** 把任意 54 个颜色索引转成 min2phase 的 facelet 串 */
    private String colorsToFacelet(int[] colors) {
        char[] c2f = new char[6];
        if (colors[4] == Cube3.UNKNOWN || colors[13] == Cube3.UNKNOWN || colors[22] == Cube3.UNKNOWN
                || colors[31] == Cube3.UNKNOWN || colors[40] == Cube3.UNKNOWN || colors[49] == Cube3.UNKNOWN) {
            char[] q = new char[54];
            java.util.Arrays.fill(q, '?');
            return new String(q);
        }
        c2f[colors[4]] = 'U';
        c2f[colors[13]] = 'R';
        c2f[colors[22]] = 'F';
        c2f[colors[31]] = 'D';
        c2f[colors[40]] = 'L';
        c2f[colors[49]] = 'B';
        StringBuilder sb = new StringBuilder(54);
        for (int i = 0; i < 54; i++) {
            if (colors[i] == Cube3.UNKNOWN) sb.append('?');
            else sb.append(c2f[colors[i]]);
        }
        return sb.toString();
    }

    /** 用给定颜色构建一张只读展开图（十字布局，与主界面一致） */
    private GridPane buildNet(int[] colors, double cell) {
        GridPane grid = new GridPane();
        grid.setHgap(2);
        grid.setVgap(2);
        grid.setStyle("-fx-alignment: center;");
        // U, R, F, D, L, B 各自的 (列起点, 行起点)
        int[][] layout = {{3, 0}, {6, 3}, {3, 3}, {3, 6}, {0, 3}, {9, 3}};
        for (int f = 0; f < 6; f++) {
            for (int i = 0; i < 9; i++) {
                Rectangle r = new Rectangle(cell, cell);
                int idx = f * 9 + i;
                r.setFill(colors == null ? Color.DIMGRAY : (colors[idx] == Cube3.UNKNOWN ? Color.web("#808080") : COLORS[colors[idx] % 6]));
                r.setStroke(Color.BLACK);
                grid.add(r, layout[f][0] + (i % 3), layout[f][1] + (i / 3));
            }
        }
        return grid;
    }

    /** 单个状态的展示列：标题 + 展开图 + facelet 串 */
    private VBox buildStateColumn(String name, int[] colors) {
        Label title = new Label(name + (colors == null ? "（未记录）" : ""));
        title.setStyle("-fx-text-fill: #e6e6f0; -fx-font-size: 15px; -fx-font-weight: bold;");

        GridPane net = buildNet(colors, 24);

        TextArea info = new TextArea(colors == null ? "—" : colorsToFacelet(colors));
        info.setEditable(false);
        info.setWrapText(true);
        info.setPrefRowCount(2);
        info.setPrefColumnCount(30);
        info.setStyle("-fx-font-family: Consolas; -fx-font-size: 11px; -fx-control-inner-background: #0b0b14; -fx-text-fill: #9fe0a0;");

        VBox box = new VBox(10, title, net, info);
        box.setStyle("-fx-alignment: center;");
        return box;
    }

    /** 弹窗：并排显示 A、B 两个模型 */
    private void showABDialog() {
        if (stateA == null && stateB == null) {
            resultArea.setText("还没有记录状态：先点「记录 A」或「记录 B」。");
            return;
        }

        Label header = new Label("A / B 状态对比");
        header.setStyle("-fx-text-fill: #d4af37; -fx-font-size: 17px; -fx-font-weight: bold;");

        HBox row = new HBox(30);
        row.setStyle("-fx-alignment: center;");
        Runnable refresh = () -> row.getChildren().setAll(
                buildStateColumn("A", stateA),
                buildStateColumn("B", stateB));
        refresh.run();

        Button swapBtn = new Button("交换 A / B");
        swapBtn.setStyle("-fx-font-size: 14px; -fx-padding: 8 16; -fx-cursor: hand;");

        Stage st = new Stage();
        st.setTitle("A / B 状态对比");

        swapBtn.setOnAction(e -> {
            if (stateB != null) for (int c : stateB) if (c == Cube3.UNKNOWN) {
                resultArea.setText("B 是部分约束，不能交换到 A（A 必须是完整状态）");
                return;
            }
            int[] t = stateA;
            stateA = stateB;
            stateB = t;
            refresh.run();
        });

        Button closeBtn = new Button("关闭");
        closeBtn.setStyle("-fx-font-size: 14px; -fx-padding: 8 16; -fx-cursor: hand;");
        closeBtn.setOnAction(e -> st.close());

        // ---- A→B 求解 ----
        TextArea abOut = new TextArea();
        abOut.setEditable(false);
        abOut.setWrapText(true);
        abOut.setPrefRowCount(3);
        abOut.setPrefColumnCount(46);
        abOut.setStyle("-fx-font-family: Consolas; -fx-font-size: 12px; -fx-control-inner-background: #0b0b14; -fx-text-fill: #9fe0a0;");
        abOut.setPromptText("点「求 A→B 解法」后这里显示转动序列");

        final String[] solHolder = {null};

        Button solveABBtn = new Button("求 A→B 解法");
        solveABBtn.setStyle("-fx-font-size: 15px; -fx-background-color: #0051BA; -fx-text-fill: white; -fx-padding: 10 22; -fx-cursor: hand;");

        Button playABBtn = new Button("从 A 演示到 B");
        playABBtn.setStyle("-fx-font-size: 15px; -fx-background-color: #009E60; -fx-text-fill: white; -fx-padding: 10 22; -fx-cursor: hand;");
        playABBtn.setDisable(true);

        solveABBtn.setOnAction(e -> {
            if (stateA == null || stateB == null) {
                abOut.setText("请先记录 A 和 B 两个状态（点主界面的「记录 A」「记录 B」）。");
                return;
            }
            try {
                Cube3 startState = new Cube3();
                startState.setColors(stateA);
                SolveRequest abReq = new SolveRequest(startState, new PartialStateTarget3(stateB), 21);
                PartialStateTarget3 abTarget = new PartialStateTarget3(stateB);
                abReq = new SolveRequest(startState, abTarget, 21);
                int freeBlocks = EnumerationSolver3.freeBlockCount(stateB);
                SolveResult rr;
                if (freeBlocks <= EnumerationSolver3.ENUM_FIRST_MAX_FREE) {
                    // 强约束（自由块少）：枚举补全首解优先 → Cubolt → θ-PDB
                    rr = SolverRegistry.byId("enum-3x3").solve(abReq);
                    if (!rr.success) rr = SolverRegistry.byId("cubolt-3x3").solve(abReq);
                    if (!rr.success) rr = SolverRegistry.byId("constraint3").solve(abReq);
                } else {
                    // 自由块多：θ-PDB 先试 → Cubolt（短超时）→ 枚举（>7 会直接跳过）
                    rr = SolverRegistry.byId("constraint3").solve(abReq);
                    if (!rr.success) rr = SolverRegistry.byId("cubolt-3x3").solve(abReq);
                    if (!rr.success) rr = SolverRegistry.byId("enum-3x3").solve(abReq);
                }
                if (!rr.success) {
                    abOut.setText("求解失败：" + rr.message);
                    playABBtn.setDisable(true);
                    solHolder[0] = null;
                    return;
                }
                String sol = formatSolution(rr.moves);
                List<String> mv = parseMoves(sol);
                solHolder[0] = sol;
                abOut.setText("A→B 解法（" + mv.size() + " 步）：\n" + sol.trim());
                playABBtn.setDisable(mv.isEmpty());
            } catch (Exception ex) {
                abOut.setText("求解异常：" + ex.getMessage());
                playABBtn.setDisable(true);
                solHolder[0] = null;
            }
        });

        playABBtn.setOnAction(e -> {
            if (solHolder[0] == null) return;
            // 1) 确认演示时检查当前模型状态：不是 A 就切回 A；已经是 A 就直接演示
            if (!java.util.Arrays.equals(state.colors(), stateA)) {
                System.arraycopy(stateA, 0, state.colors(), 0, 54);
                syncPiecesToFaceColors();
                refreshAll();
            }
            // 2) 装载 A→B 解法，关窗并开始演示
            solutionMoves = parseMoves(solHolder[0]);
            st.close();
            startGuidedDemo();
        });

        HBox tools = new HBox(14, solveABBtn, playABBtn, swapBtn, closeBtn);
        tools.setStyle("-fx-alignment: center;");

        VBox root = new VBox(16, header, row, abOut, tools);
        root.setPadding(new Insets(20));
        root.setStyle("-fx-alignment: center; -fx-background-color: #1a1a2e;");

        st.setScene(new Scene(root));
        st.show();
    }

    /** 调色板：6 个颜色 + 灰（灰=不确定，只在编辑 B 约束时可用）。选中后用点击格子填色。 */
    private HBox buildPaletteRow() {
        HBox box = new HBox(6);
        box.setStyle("-fx-alignment: center; -fx-padding: 4;");
        String[] names = {"白", "黄", "红", "橙", "蓝", "绿", "灰"};
        for (int c = 0; c < 7; c++) {
            Button b = new Button(names[c]);
            b.setUserData(c);
            b.setOnAction(e -> selectPaintColor((int) b.getUserData()));
            b.setStyle(paletteStyle(c, c == paintColor));
            paletteButtons[c] = b;
            box.getChildren().add(b);
        }
        return box;
    }

    private void selectPaintColor(int c) {
        paintColor = c;
        for (int i = 0; i < 7; i++) {
            if (paletteButtons[i] != null) paletteButtons[i].setStyle(paletteStyle(i, i == c));
        }
    }

    private String paletteStyle(int c, boolean selected) {
        Color col = displayColor(c);
        String hex = String.format("#%02X%02X%02X",
                (int) Math.round(col.getRed() * 255),
                (int) Math.round(col.getGreen() * 255),
                (int) Math.round(col.getBlue() * 255));
        String fg = (c == 0 || c == 1) ? "#111111" : "white";
        return "-fx-font-size: 13px; -fx-padding: 4 8; -fx-background-color: " + hex + "; -fx-text-fill: " + fg
                + "; -fx-border-color: " + (selected ? "#FFD24A" : "transparent") + "; -fx-border-width: 3;"
                + (selected ? " -fx-font-weight: bold;" : "");
    }

    private GridPane buildColorGrid() {
        GridPane grid = new GridPane();
        grid.setPadding(new Insets(20));
        grid.setHgap(2);
        grid.setVgap(2);
        grid.setStyle("-fx-alignment: center;");
        drawFace2D(grid, 3, 0, 0); // U
        drawFace2D(grid, 6, 3, 1); // R
        drawFace2D(grid, 3, 3, 2); // F
        drawFace2D(grid, 3, 6, 3); // D
        drawFace2D(grid, 0, 3, 4); // L
        drawFace2D(grid, 9, 3, 5); // B
        return grid;
    }

    private void drawFace2D(GridPane grid, int colOffset, int rowOffset, int faceIndex) {
        for (int i = 0; i < 9; i++) {
            int row = i / 3, col = i % 3;
            int globalIndex = faceIndex * 9 + i;

            Rectangle rect = new Rectangle(30, 30);
            rect.setFill(displayColor(displayColorAt(globalIndex)));
            rect.setStroke(Color.BLACK);
            rect.setUserData(globalIndex);
            rect.setOnMouseClicked(e -> {
                if (animating) return;
                int idx = (int) rect.getUserData();
                if (idx % 9 == 4) return;              // 中心块颜色固定，不得更改
                if (bEditMode) {
                    bDraft[idx] = paintColor;          // 调色板选中的颜色（含灰）
                    refresh2D();
                    return;
                }
                if (paintColor == Cube3.UNKNOWN) {
                    resultArea.setText("灰色（不确定）只在「编辑 B 约束」模式下可用；当前是常规填色。");
                    return;
                }
                setColor(idx, paintColor);             // 用选中的颜色，不再循环
            });
            cells2D[globalIndex] = rect;
            grid.add(rect, colOffset + col, rowOffset + row);
        }
    }

    private void setColor(int index, int colorIndex) {
        if (demoActive || bEditMode) return;
        if (index % 9 == 4) return;   // 中心块固定
        state.colors()[index] = colorIndex;
        solutionMoves.clear();
        refreshAll();
        //填色合法 返回true 并同步两个模型的打乱映射
        syncPiecesToFaceColors();
    }

    /**将 state.colors()转成min2pahse的54字符组合*/
    private String cubeStringFromState(){
        char[] c2f =new char[6];
        c2f[state.colors()[4]] = 'U';
        c2f[state.colors()[13]] = 'R';
        c2f[state.colors()[22]] = 'F';
        c2f[state.colors()[31]] = 'D';
        c2f[state.colors()[40]] = 'L';
        c2f[state.colors()[49]] = 'B';
        StringBuilder sb = new StringBuilder(54);
        for (int i = 0; i < 54; i++) sb.append(c2f[state.colors()[i]]);
        return sb.toString();
    }

    /*
    * 若当前填色合法 同步两个 模型的打乱状态
    * */

    private void syncPiecesToFaceColors() {
        if (animating) return;
        SolveResult r;
        try {
            r = SolverRegistry.byId("min2phase-3x3").solve(new SolveRequest(state, 21));
        } catch (Exception ex) {
            return;
        }
        if (!r.success) return; // 填色不合法，保持原样
        initSolvedColors();
        resetCubiesToHome();
        String sol = formatSolution(r.moves);
        if (!sol.trim().isEmpty()) {
            for (String m : invertSequence(parseMoves(sol))) {
                applyMoveInstant(m);
            }
        }
        refreshAll();
    }

    /** 逆序列：倒序 + 每步取反 */
    private List<String> invertSequence(List<String> moves) {
        List<String> out = new ArrayList<>();
        for (int i = moves.size() - 1; i >= 0; i--) {
            String m = moves.get(i);
            char f = m.charAt(0);
            String mod = m.substring(1);
            if (mod.equals("2")) out.add(f + "2");
            else if (mod.equals("'")) out.add(String.valueOf(f));
            else out.add(f + "'");
        }
        return out;
    }

    /** 不带动画地执行一步转动（更新方块位置/朝向 + state.colors()） */
    private void applyMoveInstant(String token) {
        Move mv = MoveCodec3.INSTANCE.parse(token);
        if (mv == null) return;
        int axis = mv.axis();
        int angle = mv.quarterTurns() * 90;
        List<Cubie> layerCubies = new ArrayList<>();
        for (int x = -1; x <= 1; x++)
            for (int y = -1; y <= 1; y++)
                for (int z = -1; z <= 1; z++) {
                    Cubie c = cubies[x + 1][y + 1][z + 1];
                    if (c == null) continue;
                    boolean inLayer = mv.includesLayer(Cube3.layerIndexOf(axis, x, y, z));
                    if (inLayer) layerCubies.add(c);
                }
        for (Cubie c : layerCubies) cubies[c.x + 1][c.y + 1][c.z + 1] = null;
        for (Cubie c : layerCubies) {
            int[] np = Cube3.rotateVec(axis, angle, c.x, c.y, c.z);
            c.x = np[0]; c.y = np[1]; c.z = np[2];
            cubies[c.x + 1][c.y + 1][c.z + 1] = c;
            setCubiePosition(c);
            rotateCubieGeometry(c, axis, angle);
        }
        state.apply(mv);
    }

    // ---------------------------------------------------------------- 摄像头姿态跟随

    // ---------------------------------------------------------------- 面操作箭头

    // 面索引：0=+X 1=-X 2=+Y 3=-Y 4=+Z 5=-Z
    // 程序 +Y 向下：+X=R(橙) -X=L(红) +Y=D(黄) -Y=U(白) +Z=B(绿) -Z=F(蓝)
    private static final String[] FACE_LETTER = {"R", "L", "D", "U", "B", "F"};
    private static final double[][] FACE_NORMAL = {
            {1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}, {0, 0, 1}, {0, 0, -1}
    };
    // 每个面的"右"方向（从外面看）
    private static final double[][] FACE_U = {
            {0, 0, 1}, {0, 0, -1}, {0, 0, -1}, {0, 0, -1}, {-1, 0, 0}, {1, 0, 0}
    };
    // 每个面的"上"方向（从外面看，+Y 向下，所以上是 -Y）
    private static final double[][] FACE_V = {
            {0, -1, 0}, {0, -1, 0}, {-1, 0, 0}, {1, 0, 0}, {0, -1, 0}, {0, -1, 0}
    };
    // 8 个箭头位置（面内 u,v）：上棱左/右、下棱左/右、左棱上/下、右棱上/下
    private static final double[][] ARROW_UV = {
            {-2.0 / 3, 1}, {2.0 / 3, 1},
            {-2.0 / 3, -1}, {2.0 / 3, -1},
            {-1, 2.0 / 3}, {-1, -2.0 / 3},
            {1, 2.0 / 3}, {1, -2.0 / 3}
    };
    // 每个面 8 个箭头的公式（顺序同上）
    private static final String[][] FACE_LABELS = {
            {"F'", "B", "F", "B'", "U", "D'", "U'", "D"},   // 0 +X = R
            {"B'", "F", "B", "F'", "U", "D'", "U'", "D"},   // 1 -X = L
            {"B'", "F", "B", "F'", "L", "R'", "L'", "R"},   // 2 +Y = D
            {"B'", "F", "B", "F'", "R", "L'", "R'", "L"},   // 3 -Y = U
            {"R'", "L", "R", "L'", "U", "D'", "U'", "D"},   // 4 +Z = B
            {"L'", "R", "L", "R'", "U", "D'", "U'", "D"}    // 5 -Z = F
    };

    private Point3D viewTransform(double x, double y, double z) {
        // 直接用 JavaFX 的真实变换矩阵，保证和模型渲染完全一致
        return viewGroup.getLocalToParentTransform().transform(new Point3D(x, y, z));
    }

    /** 3D 点 → 画布坐标；z 太近返回 null */
    private double[] project(Point3D p) {
        double zc = p.getZ() + 850;
        if (zc < 1) return null;
        double f = 325.0 / Math.tan(Math.toRadians(15));
        return new double[]{250 + p.getX() / zc * f, 325 - p.getY() / zc * f};
    }

    /** 第 face 个面的 4 个角（按逆时针） */
    private Point3D[] faceCorners(int face, double s) {
        return switch (face) {
            case 0 -> new Point3D[]{new Point3D(s, -s, -s), new Point3D(s, s, -s), new Point3D(s, s, s), new Point3D(s, -s, s)};
            case 1 -> new Point3D[]{new Point3D(-s, -s, s), new Point3D(-s, s, s), new Point3D(-s, s, -s), new Point3D(-s, -s, -s)};
            case 2 -> new Point3D[]{new Point3D(-s, s, -s), new Point3D(-s, s, s), new Point3D(s, s, s), new Point3D(s, s, -s)};
            case 3 -> new Point3D[]{new Point3D(-s, -s, s), new Point3D(-s, -s, -s), new Point3D(s, -s, -s), new Point3D(s, -s, s)};
            case 4 -> new Point3D[]{new Point3D(s, -s, s), new Point3D(s, s, s), new Point3D(-s, s, s), new Point3D(-s, -s, s)};
            default -> new Point3D[]{new Point3D(-s, -s, -s), new Point3D(-s, s, -s), new Point3D(s, s, -s), new Point3D(s, -s, -s)};
        };
    }

    private Point3D faceCenter(int face, double s) {
        double[] n = FACE_NORMAL[face];
        return new Point3D(n[0] * s, n[1] * s, n[2] * s);
    }

    /** 第 face 个面的第 edge 条边朝外的轴（0..5，对应 FACE_LETTER） */
    private int edgeOutwardAxis(int face, int edge) {
        Point3D[] c = faceCorners(face, 1.0);
        Point3D a = c[edge], b = c[(edge + 1) % 4];
        double mx = (a.getX() + b.getX()) / 2, my = (a.getY() + b.getY()) / 2, mz = (a.getZ() + b.getZ()) / 2;
        double ax = Math.abs(mx), ay = Math.abs(my), az = Math.abs(mz);
        if (ax >= ay && ax >= az) return mx > 0 ? 0 : 1;
        if (ay >= az) return my > 0 ? 2 : 3;
        return mz > 0 ? 4 : 5;
    }

    private void drawArrows() {
        if (arrowCanvas == null || cubeGroup == null) return;
        GraphicsContext g = arrowCanvas.getGraphicsContext2D();
        g.clearRect(0, 0, 500, 650);

        double s = SPACING + CUBIE_SIZE / 2.0;
        int best = -1;
        double bestD = 0.1;
        for (int i = 0; i < 6; i++) {
            double[] n = FACE_NORMAL[i];
            Point3D p = viewTransform(n[0], n[1], n[2]);
            double d = -p.getZ();
            if (d > bestD) { bestD = d; best = i; }
        }
        if (best < 0) return;

        Point3D[] corners = faceCorners(best, s);
        double[][] pts = new double[4][];
        for (int i = 0; i < 4; i++) {
            pts[i] = project(viewTransform(corners[i].getX(), corners[i].getY(), corners[i].getZ()));
        }
        if (pts[0] == null) return;

        g.setStroke(Color.web("#4FC3F7", 0.45));
        g.setLineWidth(1.5);
        for (int i = 0; i < 4; i++) {
            double[] a = pts[i], b = pts[(i + 1) % 4];
            if (a == null || b == null) continue;
            g.strokeLine(a[0], a[1], b[0], b[1]);
        }

        Point3D c3 = faceCenter(best, s);
        double[] ctr = project(viewTransform(c3.getX(), c3.getY(), c3.getZ()));
        if (ctr == null) return;

        for (int e = 0; e < 4; e++) {
            double[] a = pts[e], b = pts[(e + 1) % 4];
            if (a == null || b == null) continue;
            String letter = FACE_LETTER[edgeOutwardAxis(best, e)];
            double mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
            double vx = ctr[0] - mx, vy = ctr[1] - my;
            double vl = Math.hypot(vx, vy);
            if (vl < 1e-3) continue;
            vx /= vl;
            vy /= vl;
            double ex = b[0] - a[0], ey = b[1] - a[1];
            double el = Math.hypot(ex, ey);
            if (el < 1e-3) continue;
            ex /= el;
            ey /= el;
            for (int k = 0; k < 2; k++) {
                double dir = k == 0 ? 1 : -1;
                drawArrow(g, mx + vx * 22, my + vy * 22, ex * dir, ey * dir, letter + (k == 0 ? "" : "'"));
            }
        }
        g.setFill(Color.web("#FFFFFF", 0.5));
        g.fillOval(ctr[0] - 3, ctr[1] - 3, 6, 6);
    }

    private void drawArrow(GraphicsContext g, double x, double y, double dx, double dy, String label) {
        double dist = hoverX < 0 ? 999 : Math.hypot(x - hoverX, y - hoverY);
        double near = Math.max(0, 1 - dist / 140.0);
        double alpha = 0.12 + 0.63 * near;              // 最高 0.75
        Color c = Color.hsb(200 - 140 * near, 0.85, 1.0, alpha);

        double len = 26;
        double x2 = x + dx * len, y2 = y + dy * len;
        g.setStroke(c);
        g.setLineWidth(2.0);
        g.strokeLine(x, y, x2, y2);
        double nx = -dy, ny = dx;
        g.strokeLine(x2, y2, x2 - dx * 6 + nx * 4, y2 - dy * 6 + ny * 4);
        g.strokeLine(x2, y2, x2 - dx * 6 - nx * 4, y2 - dy * 6 - ny * 4);

        g.setFill(c);
        g.setFont(Font.font("Consolas", 12));
        g.fillText(label, x - 10 * dx, y - 10 * dy - 3);
    }

    private final java.util.Map<String, Image> spriteCache = new java.util.HashMap<>();

    /** 生成一张"箭头 + 公式符号"的透明贴图（符号在箭头前方） */
    private Image arrowSprite(String text) {
        return spriteCache.computeIfAbsent(text, t -> {
            Canvas c = new Canvas(96, 96);
            GraphicsContext g = c.getGraphicsContext2D();
            g.setStroke(Color.web("#4FC3F7"));
            g.setLineWidth(5);
            // 只画箭头，不画背景（避免遮挡贴纸）
            g.strokeLine(48, 86, 48, 30);
            g.strokeLine(48, 30, 30, 48);
            g.strokeLine(48, 30, 66, 48);
            javafx.scene.SnapshotParameters sp = new javafx.scene.SnapshotParameters();
            sp.setFill(Color.TRANSPARENT);
            sp.setTransform(new javafx.scene.transform.Scale(1, -1, 48, 48));
            return c.snapshot(sp, null);
        });
    }

    /** 执行一个公式记号：直接复用原有的公式播放逻辑 */
    private void turnToken(String token) {
        if (token == null || token.isEmpty() || demoActive) return;
        if (resultArea != null) resultArea.setText("执行: " + token);
        playMoves(java.util.Collections.singletonList(token), 200, () -> {});
    }

    /** 平面箭头：贴在面上，法向=面法向，+Y=dir；corner 用于按角块分组悬停 */
    private javafx.scene.Node flatArrow(Point3D pos, Point3D dir, Point3D n, String text, Point3D corner) {
        PhongMaterial mat = new PhongMaterial();
        mat.setDiffuseMap(arrowSprite(text));
        Box plane = new Box(38, 38, 0.6);
        plane.setMaterial(mat);
        plane.setUserData(corner);

        Point3D u = dir.crossProduct(n).normalize();
        javafx.scene.transform.Affine a = new javafx.scene.transform.Affine(
                u.getX(), dir.getX(), n.getX(), pos.getX(),
                u.getY(), dir.getY(), n.getY(), pos.getY(),
                u.getZ(), dir.getZ(), n.getZ(), pos.getZ());
        plane.getTransforms().add(a);
        plane.setOnMouseClicked(e -> {
            turnToken(text);
            e.consume();
        });
        plane.setOnMouseEntered(e -> fadeCorner(corner, 0.75));
        plane.setOnMouseExited(e -> fadeCorner(corner, 0.12));
        return plane;
    }

    /** 方向 → 相邻面字母 */
    private String axisLetter(Point3D d) {
        double ax = Math.abs(d.getX()), ay = Math.abs(d.getY()), az = Math.abs(d.getZ());
        if (ax >= ay && ax >= az) return d.getX() > 0 ? "R" : "L";
        if (ay >= az) return d.getY() > 0 ? "U" : "D";
        return d.getZ() > 0 ? "B" : "F";
    }

    /** （旧）3D 箭头实现，保留备用 */
    private void updateArrows3D() {
        if (arrowGroup == null) return;
        arrowGroup.getChildren().clear();

        Transform t = viewGroup.getLocalToParentTransform();
        int best = -1;
        double bestD = 0.1;
        for (int i = 0; i < 6; i++) {
            double[] n = FACE_NORMAL[i];
            Point3D p = t.transform(new Point3D(n[0], n[1], n[2]));
            double d = -p.getZ();
            if (d > bestD) { bestD = d; best = i; }
        }
        if (best < 0) return;

        double[] nn = FACE_NORMAL[best];
        Point3D normal = new Point3D(nn[0], nn[1], nn[2]);
        double s = SPACING + CUBIE_SIZE / 2.0;
        Point3D uAxis = new Point3D(FACE_U[best][0], FACE_U[best][1], FACE_U[best][2]);
        Point3D vAxis = new Point3D(FACE_V[best][0], FACE_V[best][1], FACE_V[best][2]);

        for (int k = 0; k < 8; k++) {
            double su = ARROW_UV[k][0];
            double sv = ARROW_UV[k][1];
            Point3D perp = Math.abs(sv) > 0.9 ? vAxis.multiply(Math.signum(sv)) : uAxis.multiply(Math.signum(su));
            Point3D pos = uAxis.multiply(su * s).add(vAxis.multiply(sv * s))
                    .add(normal.multiply(s + 6))
                    .add(perp.multiply(22));
            Point3D corner = uAxis.multiply(Math.signum(su) * s)
                    .add(vAxis.multiply(Math.signum(sv) * s))
                    .add(normal.multiply(s));
            arrowGroup.getChildren().add(flatArrow(pos, perp, normal, FACE_LABELS[best][k], corner));
        }

        // 中心块：单击面顺、双击面逆
        final String faceTok = FACE_LETTER[best];
        Box centerBtn = new Box(48, 48, 0.6);
        PhongMaterial cm = new PhongMaterial();
        // 全透明贴图：不改变中心块颜色，但仍可被点击
        cm.setDiffuseMap(new javafx.scene.image.WritableImage(1, 1));
        centerBtn.setMaterial(cm);
        javafx.scene.transform.Affine ca = new javafx.scene.transform.Affine(
                uAxis.getX(), vAxis.getX(), normal.getX(), normal.getX() * (s + 5),
                uAxis.getY(), vAxis.getY(), normal.getY(), normal.getY() * (s + 5),
                uAxis.getZ(), vAxis.getZ(), normal.getZ(), normal.getZ() * (s + 5));
        centerBtn.getTransforms().add(ca);
        final javafx.animation.PauseTransition[] pend = new javafx.animation.PauseTransition[1];
        centerBtn.setOnMouseClicked(e -> {
            if (e.getClickCount() >= 2) {
                if (pend[0] != null) pend[0].stop();
                turnToken(faceTok + "'");
            } else {
                pend[0] = new javafx.animation.PauseTransition(javafx.util.Duration.millis(220));
                pend[0].setOnFinished(ev -> turnToken(faceTok));
                pend[0].play();
            }
            e.consume();
        });
        arrowGroup.getChildren().add(centerBtn);

        updateArrowHover(hoverX, hoverY);
    }

    /** 悬停渐变：同一角块的两个箭头一起淡入/淡出（磨砂式过渡） */
    private void fadeCorner(Point3D corner, double target) {
        if (arrowGroup == null) return;
        for (javafx.scene.Node node : arrowGroup.getChildren()) {
            if (!java.util.Objects.equals(node.getUserData(), corner)) continue;
            javafx.animation.FadeTransition ft =
                    new javafx.animation.FadeTransition(javafx.util.Duration.millis(180), node);
            ft.setToValue(target);
            ft.play();
        }
    }

    /** 旧的按距离渐变（3D 节点无法直接得到屏幕坐标，保留备用） */
    private void updateArrowHover(double sx, double sy) {
        if (arrowGroup == null) return;
    }

    /** 3D 点 → 画布 2D 坐标（相机在 z=-850，+Y 向下） */
    private double[] project2D(Point3D p) {
        Point3D w = viewGroup.getLocalToParentTransform().transform(p);
        double zc = w.getZ() + 850;
        if (zc < 1) return null;
        double f = 325.0 / Math.tan(Math.toRadians(15));
        return new double[]{250 + w.getX() / zc * f, 325 + w.getY() / zc * f};
    }

    /** 计算最大可见面的 8 个箭头的屏幕位置与方向，并重画 */
    private void updateArrows() {
        arrows2D.clear();
        if (arrowCanvas == null) return;

        Transform t = viewGroup.getLocalToParentTransform();
        int best = -1;
        double bestD = 0.1;
        for (int i = 0; i < 6; i++) {
            double[] n = FACE_NORMAL[i];
            Point3D p = t.transform(new Point3D(n[0], n[1], n[2]));
            double d = -p.getZ();
            if (d > bestD) { bestD = d; best = i; }
        }
        if (best < 0) { draw2D(); return; }

        double s = SPACING + CUBIE_SIZE / 2.0;
        Point3D normal = new Point3D(FACE_NORMAL[best][0], FACE_NORMAL[best][1], FACE_NORMAL[best][2]);
        Point3D uAxis = new Point3D(FACE_U[best][0], FACE_U[best][1], FACE_U[best][2]);
        Point3D vAxis = new Point3D(FACE_V[best][0], FACE_V[best][1], FACE_V[best][2]);

        for (int k = 0; k < 8; k++) {
            double suRaw = ARROW_UV[k][0];
            double svRaw = ARROW_UV[k][1];

            int au = axisOfDir(uAxis), av = axisOfDir(vAxis);
            double c0u = layerCenterAlong(au, 0), c2u = layerCenterAlong(au, 2);
            double c0v = layerCenterAlong(av, 0), c2v = layerCenterAlong(av, 2);
            double signU = uAxis.getX() + uAxis.getY() + uAxis.getZ();
            double signV = vAxis.getX() + vAxis.getY() + vAxis.getZ();

            double su, sv;
            if (Math.abs(suRaw) > 0.9) {
                su = Math.signum(suRaw);
            } else {
                double world = suRaw < 0
                        ? (signU > 0 ? c0u : c2u)
                        : (signU > 0 ? c2u : c0u);
                // 世界坐标 → 面内坐标（面轴可能反向）
                su = world * signU / s;
            }
            if (Math.abs(svRaw) > 0.9) {
                sv = Math.signum(svRaw);
            } else {
                double world = svRaw < 0
                        ? (signV > 0 ? c0v : c2v)
                        : (signV > 0 ? c2v : c0v);
                sv = world * signV / s;
            }

            Point3D pos = uAxis.multiply(su * s).add(vAxis.multiply(sv * s)).add(normal.multiply(s + 4));
            String label = FACE_LABELS[best][k];
            char lf = Character.toUpperCase(label.charAt(0));
            Point3D axis = (lf == 'U' || lf == 'D') ? Rotate.Y_AXIS
                    : ((lf == 'L' || lf == 'R') ? Rotate.X_AXIS : Rotate.Z_AXIS);
            int baseSign = (lf == 'U' || lf == 'L' || lf == 'F') ? 1 : -1;
            int sign = baseSign * (label.endsWith("'") ? -1 : 1);
            double[] hit = project2D(pos);
            if (hit == null) continue;
            arrows2D.add(new Object[]{pos, axis, sign, label, hit[0], hit[1]});
        }

        // 中心块位置：用中间层的实际中心（镜面模式下中间层也偏心）
        int auC = axisOfDir(uAxis), avC = axisOfDir(vAxis);
        double signUC = uAxis.getX() + uAxis.getY() + uAxis.getZ();
        double signVC = vAxis.getX() + vAxis.getY() + vAxis.getZ();
        double uc = layerCenterAlong(auC, 1) * signUC / s;
        double vc = layerCenterAlong(avC, 1) * signVC / s;
        Point3D centerPos = uAxis.multiply(uc * s).add(vAxis.multiply(vc * s)).add(normal.multiply(s + 2));
        double[] cc = project2D(centerPos);
        if (cc != null) {
            centerX = cc[0];
            centerY = cc[1];
            centerFace = FACE_LETTER[best];
        }
        draw2D();
    }

    /** 方向 → 轴索引 0/1/2 */
    private int axisOfDir(Point3D d) {
        double ax = Math.abs(d.getX()), ay = Math.abs(d.getY()), az = Math.abs(d.getZ());
        if (ax >= ay && ax >= az) return 0;
        return ay >= az ? 1 : 2;
    }

    /** 第 i 层（0..2）沿该轴的世界坐标中心（镜面按实际厚度，普通按等距） */
    private double layerCenterAlong(int axis, int i) {
        if (!mirrorMode) return (i - 1) * SPACING;
        double acc = -MIRROR_LENGTH / 2.0;
        for (int j = 0; j < i; j++) acc += MIRROR_T[axis][j];
        return acc + MIRROR_T[axis][i] / 2.0;
    }

    /** 镜面魔方专用：箭头放在角块附近，沿各自棱向中点内收，避免两箭头挤在一起 */
    private double[] mirrorArrowUV(double suRaw, double svRaw) {
        final double inset = 0.82;   // 1=角上；越小越靠棱中点
        double su = Math.abs(suRaw) > 0.9 ? Math.signum(suRaw) : Math.signum(suRaw) * inset;
        double sv = Math.abs(svRaw) > 0.9 ? Math.signum(svRaw) : Math.signum(svRaw) * inset;
        return new double[]{su, sv};
    }

    /** 镜面魔方各轴的分层数据（厚度 / 边界 / 层中心 / 归一化中心），供计算箭头位置 */
    private String mirrorLayerInfo() {
        StringBuilder sb = new StringBuilder("镜面层数据 (L=" + String.format("%.2f", MIRROR_LENGTH) + ")\n");
        String[] names = {"X", "Y", "Z"};
        for (int a = 0; a < 3; a++) {
            double[] t = MIRROR_T[a];
            double acc = -MIRROR_LENGTH / 2.0;
            StringBuilder th = new StringBuilder();
            StringBuilder bd = new StringBuilder();
            StringBuilder ct = new StringBuilder();
            for (int i = 0; i < 3; i++) {
                th.append(String.format("%.2f ", t[i]));
                bd.append(String.format("%.2f ", acc));
                double c = acc + t[i] / 2.0;
                ct.append(String.format("%.2f(%.3f) ", c, (c + MIRROR_LENGTH / 2.0) / MIRROR_LENGTH));
                acc += t[i];
            }
            bd.append(String.format("%.2f", acc));
            sb.append(names[a]).append(": 厚度[").append(th).append("] 边界[").append(bd)
                    .append("] 中心[").append(ct).append("]\n");
        }
        return sb.toString();
    }

    /** 画 8 个 2D 箭头 + 中心圈：箭头是"该层棱扫过的圆柱曲面"上的带 */
    private void draw2D() {
        if (arrowCanvas == null) return;
        GraphicsContext g = arrowCanvas.getGraphicsContext2D();
        g.clearRect(0, 0, arrowCanvas.getWidth(), arrowCanvas.getHeight());

        for (Object[] a : arrows2D) {
            Point3D p0 = (Point3D) a[0];
            Point3D axis = (Point3D) a[1];
            int sign = (Integer) a[2];
            double hx = (Double) a[4], hy = (Double) a[5];

            double d = hoverX < 0 ? 999 : Math.hypot(hoverX - hx, hoverY - hy);
            double near = Math.max(0, 1 - d / 110.0);
            double alpha = 0.12 + 0.63 * near;               // 最高 0.75
            Color c = Color.hsb(200 - 140 * near, 0.85, 1.0, alpha);

            // 沿旋转弧采样，带宽沿转轴 → 贴在棱扫过的圆柱面上
            int N = 8;
            double sweep = 9, w = 12, headW = 22, headLen = 10;
            double[][] L = new double[N + 1][];
            double[][] R = new double[N + 1][];
            Point3D lastP = null, prevP = null;
            for (int t = 0; t <= N; t++) {
                double ang = sign * sweep * t / N;
                Point3D p = new Rotate(ang, axis).transform(p0);
                L[t] = project2D(p.add(axis.multiply(w / 2)));
                R[t] = project2D(p.subtract(axis.multiply(w / 2)));
                prevP = lastP;
                lastP = p;
            }

            boolean ok = lastP != null && prevP != null;
            for (int t = 0; t <= N && ok; t++) {
                if (L[t] == null || R[t] == null) ok = false;
            }
            if (!ok) continue;

            Point3D tan = lastP.subtract(prevP);
            if (tan.magnitude() < 1e-6) continue;
            tan = tan.normalize();
            double[] tip2 = project2D(lastP.add(tan.multiply(headLen)));
            double[] hl2 = project2D(lastP.add(axis.multiply(headW / 2)));
            double[] hr2 = project2D(lastP.subtract(axis.multiply(headW / 2)));
            if (tip2 == null || hl2 == null || hr2 == null) continue;

            g.setFill(c);
            g.beginPath();
            g.moveTo(L[0][0], L[0][1]);
            for (int t = 1; t <= N; t++) g.lineTo(L[t][0], L[t][1]);
            g.lineTo(hl2[0], hl2[1]);
            g.lineTo(tip2[0], tip2[1]);
            g.lineTo(hr2[0], hr2[1]);
            for (int t = N; t >= 0; t--) g.lineTo(R[t][0], R[t][1]);
            g.closePath();
            g.fill();
        }

        if (!Double.isNaN(centerX)) {
            double d = hoverX < 0 ? 999 : Math.hypot(hoverX - centerX, hoverY - centerY);
            double near = Math.max(0, 1 - d / 100.0);
            g.setStroke(Color.hsb(200 - 140 * near, 0.55, 1.0, 0.10 + 0.45 * near));
            g.setLineWidth(2);
            g.strokeOval(centerX - 13, centerY - 13, 26, 26);
        }
    }

    /** 开启后视角由颜色跟踪（魔方位置）接管，鼠标拖拽暂停，避免两路同时写旋转 */
    private void setPoseMode(boolean on) {
        if (on && poseTracker == null) {
            poseTracker = new CubePoseTracker(this::onPoseUpdate);
            if (hasProfile) poseTracker.setProfile(calibHsv);
            // 自动加载检测模型：优先 YOLO-World，其次旧模型
            java.io.File wf = new java.io.File("D:/cube-dataset/cube_world.onnx");
            java.io.File mf = wf.exists() ? wf : new java.io.File("D:/cube-dataset/best.onnx");
            if (mf.exists()) poseTracker.loadDetector(mf.getAbsolutePath());
        }
        poseMode = on;
        camToggle.setSelected(on);
        camToggle.setStyle(overlayToggleStyle(on));
        if (on) {
            poseTracker.start();
            resultArea.setText("摄像头跟随已开启");
        } else {
            if (poseTracker != null) poseTracker.stop();
            poseRotate.setAngle(0);
            camPreview.setImage(null);
            camStatus.setText("摄像头未启动");
            resultArea.setText("摄像头跟随已关闭，鼠标拖拽恢复。");
        }
    }

    /** 一条「标签 + 滑条」的阈值调节行：拖动时实时下发到跟踪线程 */
    private VBox tuneRow(String name, double min, double max, double init, IntConsumer apply) {
        Label label = new Label(name + "=" + (int) init);
        label.setStyle("-fx-text-fill: #9ADFFF; -fx-font-size: 11px;");
        Slider slider = new Slider(min, max, init);
        slider.setPrefWidth(150);
        slider.valueProperty().addListener((obs, ov, nv) -> {
            int v = (int) Math.round(nv.doubleValue());
            label.setText(name + "=" + v);
            if (poseTracker != null) apply.accept(v);
        });
        return new VBox(1, label, slider);
    }

    /** 追踪线程回调，必须切回 FX 线程再改场景图 */
    private void onPoseUpdate(double angleDeg, Point3D axis, Image preview, String status) {
        Platform.runLater(() -> {
            if (!poseMode) return;
            // 致命错误（摄像头打不开/库加载失败/线程异常）：自动退出跟随，把鼠标还给用户
            if (status != null && (status.startsWith("摄像头打不开")
                    || status.startsWith("OpenCV")
                    || status.startsWith("错误"))) {
                setPoseMode(false);
                resultArea.setText("摄像头跟随已自动关闭：" + status);
                return;
            }
            poseRotate.setAxis(axis);
            poseRotate.setAngle(angleDeg);
            if (preview != null) camPreview.setImage(preview);
            if (status != null) camStatus.setText(status);
        });
    }

    // ---------------------------------------------------------------- 颜色配置持久化

    private String profilePath(int slot) {
        return System.getProperty("user.home") + java.io.File.separator + "cube-colors-" + (slot + 1) + ".txt";
    }

    private String lastSlotPath() {
        return System.getProperty("user.home") + java.io.File.separator + "cube-colors-last.txt";
    }

    private void saveProfile(int slot, int[][] hsv) {
        try {
            List<String> lines = new ArrayList<>();
            for (int i = 0; i < 6; i++) {
                lines.add(hsv[i][0] + "," + hsv[i][1] + "," + hsv[i][2]);
            }
            java.nio.file.Files.write(java.nio.file.Paths.get(profilePath(slot)), lines);
            java.nio.file.Files.write(java.nio.file.Paths.get(lastSlotPath()),
                    java.util.Collections.singletonList(String.valueOf(slot)));
            resultArea.setText("已保存到 " + profilePath(slot));
        } catch (Exception ex) {
            resultArea.setText("保存失败: " + ex.getMessage());
        }
    }

    private int[][] loadProfile(int slot) {
        try {
            java.nio.file.Path p = java.nio.file.Paths.get(profilePath(slot));
            if (!java.nio.file.Files.exists(p)) return null;
            List<String> lines = java.nio.file.Files.readAllLines(p);
            if (lines.size() < 6) return null;
            int[][] hsv = new int[6][3];
            for (int i = 0; i < 6; i++) {
                String[] parts = lines.get(i).split(",");
                for (int k = 0; k < 3; k++) hsv[i][k] = Integer.parseInt(parts[k].trim());
            }
            return hsv;
        } catch (Exception ex) {
            return null;
        }
    }

    @Override
    public void stop() {
        if (poseTracker != null) poseTracker.stop();
        if (voice != null) voice.stopListening();
    }

    public static void main(String[] args) {
        System.setProperty("file.encoding", "UTF-8");
        // 中文 Windows 上 JNA 默认按系统 ANSI 码页(GBK)转换字符串，
        // 会让 vosk 的语法词乱码导致识别不到「下一步」；必须在 JNA 类加载前设好
        System.setProperty("jna.encoding", "UTF-8");
        launch(args);
    }
}
