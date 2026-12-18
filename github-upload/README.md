# 3DCube — 3D 魔方求解器

一个 3×3 魔方项目，包含 **JavaFX 桌面版** 与 **Three.js 网页版**。

## 功能

- 3D 魔方模型：普通 / 镜面（1:3:5 层厚）
- 四种求解：min2phase（Kociemba 两阶段）、层先法（LBL）、CFOP、桥式（Roux）
- **A→B 路径**：记录任意两个状态 A、B，求 A→B 的转动序列并逐步演示（V = B⁻¹·A）
- 语音引导演示（桌面端 SAPI 合成；网页端为预合成 wav，本仓库未附）
- 网页端：拖拽视角（以按下点为锚，回到起点即回原视角）、填色、页面自测 `#selftest`
- 桌面端附加：摄像头姿态跟踪（OpenCV + ONNX）、语音识别（Vosk）

## 目录结构

```
├─ pom.xml                      桌面端 Maven 配置
├─ src/main/java/
│  ├─ CubeApp.java              桌面端主程序（JavaFX）
│  ├─ VoiceGuide.java           语音合成 / 播放 / 识别
│  ├─ CubeDemo.java             摄像头演示
│  ├─ CubeDetector.java         ONNX 魔方检测
│  ├─ CubePoseTracker.java      姿态跟踪
│  ├─ DetectorTest.java         检测测试
│  └─ min2phase/                求解内核（Kociemba 两阶段）
│     ├─ Search.java  CubieCube.java  CoordCube.java
│     ├─ Util.java    Tools.java
│     ├─ ABPathSolver.java  ABPathCli.java    A→B 路径
└─ cube-web/                    网页版（纯静态）
   ├─ index.html  style.css  app.js  favicon.svg
   └─ vendor/                   three.js、min2phase.js、solver-worker.js、cfop/roux/lbl
```

## 运行

### 桌面端

要求 JDK 17 + Maven。

```bash
mvn javafx:run
```

依赖（见 `pom.xml`）：JavaFX 17.0.6、OpenCV 4.9.0-0、ONNX Runtime 1.17.0、
Vosk 0.3.45、JNA 5.17.0、javafx-maven-plugin 0.0.8。

以下模型文件**不随仓库提供**，代码中默认路径为：

- ONNX 模型：`D:/cube-dataset/cube_world.onnx`（或 `best.onnx`）— 见 `CubeApp.java`
- Vosk 中文模型：`D:/cube-dataset/vosk-model-small-cn-0.22` — 见 `VoiceGuide.MODEL_CANDIDATES`

（不需要摄像头/语音功能时可忽略这两个模型。）

### 网页端

纯静态站点，使用 ES Module，**必须经 HTTP 服务打开**（不能直接 `file://`）：

```bash
cd cube-web
python -m http.server 8000
# 浏览器打开 http://localhost:8000/
```

语音 wav（`voice/`、`voice-mid/`、`voice-slow/`、`voice-slower/`，共约 22.6 MB）
未包含在本仓库中：语音会自动回退到浏览器 `speechSynthesis`（TTS）或不发声，
求解、A→B、演示、拖拽视角等其余功能不受影响。
如需完整语音，可把 wav 目录放进 `cube-web/`。

### 页面自测

打开 `http://localhost:8000/index.html#selftest`，会运行 `runSelfTest(5)`：
4 种求解器 × 5 个随机状态，以及 A→B 用例，结果写在页面上。

## 第三方

- [three.js](https://threejs.org/)（MIT）及 addons：`cube-web/vendor/`
- min2phase（Kociemba 两阶段算法）的 JS 移植与其它 JS 解法：`cube-web/vendor/`

## License

暂未附加许可证。
