import javafx.application.Platform;
import org.vosk.Model;
import org.vosk.Recognizer;

import javax.sound.sampled.AudioFormat;
import javax.sound.sampled.AudioInputStream;
import javax.sound.sampled.AudioSystem;
import javax.sound.sampled.Clip;
import javax.sound.sampled.TargetDataLine;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * 全离线语音引导：
 * - TTS：SAPI 优先晓晓自然语音（NaturalVoiceSAPIAdapter 桥接本地语音包），缺失时回退 Windows 自带
 *   Huihui，把提示语预合成 wav，缓存到 ~/.cube-voice，javax.sound 播放；
 * - 指令识别：Vosk 离线中文模型识别「下一步 / 停止」（代码保留，但演示流程已改用回车键控制，不再启用）；
 * - 不联网、不花钱、不依赖大模型；合成失败时由界面文字兜底。
 */
public class VoiceGuide {

    public interface CommandListener {
        /** "next" = 下一步，"stop" = 停止 */
        void onCommand(String command);
    }

    public interface StatusListener {
        void onStatus(String message);
    }

    private static final String[] MODEL_CANDIDATES = {
            "D:/cube-dataset/vosk-model-small-cn-0.22",
            "D:/cube-dataset/vosk-model-small-cn",
            System.getProperty("user.home") + "/.cube-voice/vosk-model-small-cn-0.22"
    };

    private final StatusListener status;
    private volatile CommandListener commandListener;
    // 单线程队列：保证提示语按顺序一条条播完，不会互相打断
    private final ExecutorService playQueue =
            Executors.newSingleThreadExecutor(r -> daemon("cube-voice-play", r));
    private final ConcurrentHashMap<String, Object> genLocks = new ConcurrentHashMap<>();
    private Clip clip;

    private Thread listenThread;
    private volatile boolean listening = false;
    private static Model model;
    private static boolean modelTried = false;

    public VoiceGuide(StatusListener status) {
        this.status = status;
    }

    private static Thread daemon(String name, Runnable r) {
        Thread t = new Thread(r, name);
        t.setDaemon(true);
        return t;
    }

    public void setCommandListener(CommandListener l) {
        this.commandListener = l;
    }

    // ---------------------------------------------------------------- TTS 播放

    /** 按顺序播放若干段提示语（每段一个缓存 wav，缺失时现场合成） */
    public void speak(String... parts) {
        speak(null, null, parts);
    }

    /** 播放提示语，全部播完后执行 whenDone（回调在播放线程上，需要操作界面时请切回 UI 线程） */
    public void speakThen(Runnable whenDone, String... parts) {
        speak(null, whenDone, parts);
    }

    /** 这些句子是否已有缓存音频（用来判断"有没有语音"，没有就不做语音同步延迟） */
    public boolean hasVoice(String... parts) {
        boolean any = false;
        for (String p : parts) {
            if (p == null || p.isEmpty()) continue;
            any = true;
            Path wav = wavPath(p);
            try {
                if (!Files.exists(wav) || Files.size(wav) <= 100) return false;
            } catch (Exception e) {
                return false;
            }
        }
        return any;
    }

    /** 估算若干段提示语的总播放时长（毫秒）：优先读缓存 wav 的真实时长，缺失时按字数估算 */
    public long durationMs(String... parts) {
        long total = 0;
        for (String p : parts) {
            if (p == null || p.isEmpty()) continue;
            long ms = 0;
            Path wav = wavPath(p);
            try {
                if (Files.exists(wav) && Files.size(wav) > 100) {
                    try (AudioInputStream in = AudioSystem.getAudioInputStream(wav.toFile())) {
                        ms = (long) (in.getFrameLength() * 1000.0 / in.getFormat().getFrameRate());
                    }
                }
            } catch (Exception ignored) {
            }
            if (ms <= 0) ms = Math.max(400, p.length() * 200L);   // 估算兜底
            total += ms + 250;   // 与播放时段间停顿一致
        }
        return total;
    }

    /** 播放提示语：第一段即将开口时回调 onStart（播放线程上，操作界面请切回 UI 线程），
     *  全部播完后执行 whenDone；第一段合成失败时也会触发 onStart，避免调用方流程被卡住 */
    public void speak(Runnable onStart, Runnable whenDone, String... parts) {
        List<String> list = new ArrayList<>();
        for (String p : parts) {
            if (p != null && !p.isEmpty()) list.add(p);
        }
        playQueue.execute(() -> {
            boolean started = false;
            for (int i = 0; i < list.size(); i++) {
                String part = list.get(i);
                Path wav = wavPath(part);
                try {
                    ensureWav(part, wav);
                } catch (Exception e) {
                    fireStatus("语音合成不可用：" + e.getMessage() + "（提示文字已显示在界面上）");
                }
                if (!started) {
                    started = true;
                    if (onStart != null) onStart.run();
                }
                try {
                    playWav(wav);
                    if (i < list.size() - 1) Thread.sleep(250);
                } catch (InterruptedException ignored) {
                    break;
                }
            }
            if (whenDone != null) whenDone.run();
        });
    }

    /** 后台预合成常用提示语（首次约需几十秒，只跑一次，之后全部走缓存） */
    public void prewarmAsync() {
        List<String> all = new ArrayList<>();
        for (int i = 1; i <= 30; i++) {
            all.add("第 " + i + " 步，");
        }
        all.add("开始还原演示。");
        all.add("请将蓝色面正对自己，同时保持白色面朝向上方。");
        all.add("还原完成，恭喜！");
        all.add("演示已停止。");
        for (String f : new String[]{"U", "D", "R", "L", "F", "B"}) {
            for (String m : new String[]{"", "'", "2"}) {
                all.add(moveToChinese(f + m));
            }
        }
        prewarm(all);
    }

    /** 预合成若干步的播报语：每 5 步一批共用一个 PowerShell（摊薄启动开销），
     *  一批完成即落盘可用；from..to 为步骤下标区间（左闭右开） */
    public void prewarmSteps(java.util.List<String> tokens, int from, int to) {
        if (tokens == null || tokens.isEmpty()) return;
        final int a = Math.max(0, from), b = Math.min(tokens.size(), to);
        if (a >= b) return;
        daemon("cube-voice-steps", () -> {
            final int chunk = 5;
            for (int s = a; s < b; s += chunk) {
                int e = Math.min(b, s + chunk);
                List<String> phrases = new ArrayList<>();
                for (int i = s; i < e; i++) {
                    phrases.add("第 " + (i + 1) + " 步，");
                    phrases.add(moveToChinese(tokens.get(i)));
                }
                try {
                    generateBatch(phrases);
                } catch (Exception ignored) {
                }
            }
        }).start();
    }

    /** 预合成全部步骤 */
    public void prewarmSteps(java.util.List<String> tokens) {
        if (tokens != null) prewarmSteps(tokens, 0, tokens.size());
    }

    private void prewarm(List<String> phrases) {
        List<String> missing = new ArrayList<>();
        for (String p : phrases) {
            if (!Files.exists(wavPath(p))) missing.add(p);
        }
        if (missing.isEmpty()) return;
        daemon("cube-voice-prewarm", () -> {
            try {
                generateBatch(missing);
            } catch (Exception ignored) {
                // 预合成失败不报错：播放时还会按需单条合成
            }
        }).start();
    }

    /** 一步转动的中文读法（用户规定措辞，与屏幕动画方向一致）：
     *  R/R' → 右边这一列向上/向下；L'/L → 左边一列向上/向下；
     *  F/F' → 正面顺/逆时针；B'/B → 背面顺/逆时针（按屏幕所见方向）；
     *  U/U' → 上面一层向左/向右；D'/D → 下面一层向左/向右；带 2 → 180 度。 */
    public static String moveToChinese(String token) {
        if (token == null || token.isEmpty()) return "";
        char f = Character.toUpperCase(token.charAt(0));
        boolean prime = token.indexOf('\'') >= 0;
        boolean twice = token.indexOf('2') >= 0;
        String deg = twice ? "180" : "90";
        String verb;
        switch (f) {
            case 'U': verb = prime ? "上面一层，向右旋转" : "上面一层，向左旋转"; break;
            case 'D': verb = prime ? "下面一层，向左旋转" : "下面一层，向右旋转"; break;
            case 'R': verb = prime ? "右边一列，向下旋转" : "右边一列，向上旋转"; break;
            case 'L': verb = prime ? "左边一列，向上旋转" : "左边一列，向下旋转"; break;
            case 'F': verb = prime ? "正面，逆时针旋转" : "正面，顺时针旋转"; break;
            case 'B': verb = prime ? "背面，顺时针旋转" : "背面，逆时针旋转"; break;
            default: return token;
        }
        return verb + deg + "度。";
    }

    private Path cacheDir() {
        return Paths.get(System.getProperty("user.home"), ".cube-voice");
    }

    private Path wavPath(String text) {
        try {
            // "v3|" 版本盐：换晓晓自然语音后旧缓存（Huihui 音色）全部失效，重新合成
            byte[] d = MessageDigest.getInstance("SHA-1").digest(("v3|" + text).getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder("sapi_");
            for (byte b : d) sb.append(String.format("%02x", b));
            return cacheDir().resolve(sb.append(".wav").toString());
        } catch (Exception e) {
            return cacheDir().resolve("sapi_" + Math.abs(text.hashCode()) + ".wav");
        }
    }

    private void ensureWav(String text, Path wav) throws Exception {
        if (Files.exists(wav) && Files.size(wav) > 100) return;
        Object lock = genLocks.computeIfAbsent(wav.toString(), k -> new Object());
        synchronized (lock) {
            if (Files.exists(wav) && Files.size(wav) > 100) return;
            generateWav(text, wav);
        }
    }

    private void generateWav(String text, Path wav) throws Exception {
        Path tmp = tmpPath(wav);
        StringBuilder sb = speechPreamble();
        sb.append("$s.SetOutputToWaveFile('").append(tmp.toAbsolutePath()).append("'); ");
        sb.append("$s.Speak('").append(text.replace("'", "''")).append("'); ");
        sb.append("$s.Dispose();");
        try {
            runPowerShell(sb.toString(), 120);
            if (!Files.exists(tmp) || Files.size(tmp) < 100) {
                throw new IOException("生成的音频文件异常");
            }
            // 先写临时文件、合成完整后再改名：中断产生的残缺 wav 永远不会进缓存
            Files.move(tmp, wav, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(tmp);
        }
    }

    private void generateBatch(List<String> texts) throws Exception {
        Files.createDirectories(cacheDir());
        List<Path[]> pairs = new ArrayList<>();
        StringBuilder sb = speechPreamble();
        for (String t : texts) {
            Path w = wavPath(t);
            if (Files.exists(w) && Files.size(w) > 100) continue;
            Path tmp = tmpPath(w);
            pairs.add(new Path[]{tmp, w});
            sb.append("$s.SetOutputToWaveFile('").append(tmp.toAbsolutePath()).append("'); ");
            sb.append("$s.Speak('").append(t.replace("'", "''")).append("'); ");
        }
        if (pairs.isEmpty()) return;
        sb.append("$s.Dispose();");
        try {
            runPowerShell(sb.toString(), 600);
            for (Path[] p : pairs) {
                if (Files.exists(p[0]) && Files.size(p[0]) > 100) {
                    Files.move(p[0], p[1], StandardCopyOption.REPLACE_EXISTING);
                }
            }
        } finally {
            for (Path[] p : pairs) Files.deleteIfExists(p[0]);
        }
    }

    private Path tmpPath(Path wav) {
        // 唯一临时名：批量预合成与按需合成可能同时进行，避免互相覆盖
        return wav.resolveSibling(wav.getFileName() + ".tmp" + Long.toHexString(System.nanoTime()));
    }

    /** 打开 SAPI 合成器：优先晓晓自然语音（NaturalVoiceSAPIAdapter 桥接），
     *  拿不到时回退 Huihui 并放慢语速 */
    private StringBuilder speechPreamble() {
        StringBuilder sb = new StringBuilder();
        sb.append("Add-Type -AssemblyName System.Speech; ");
        sb.append("$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ");
        sb.append("$natural = $false; ");
        sb.append("try { $s.SelectVoice('Microsoft Xiaoxiao'); $natural = $true } ");
        sb.append("catch { try { $s.SelectVoice('Microsoft Huihui Desktop') } ");
        sb.append("catch { try { $s.SelectVoice('Microsoft Huihui') } catch {} } }; ");
        sb.append("if ($natural) { $s.Rate = 0 } else { $s.Rate = -2 }; ");
        return sb;
    }

    /** 用 -EncodedCommand（UTF-16LE Base64）执行 PowerShell，彻底避开中文编码问题 */
    private void runPowerShell(String script, long timeoutSec) throws Exception {
        Files.createDirectories(cacheDir());
        String b64 = Base64.getEncoder().encodeToString(script.getBytes(StandardCharsets.UTF_16LE));
        Process p = new ProcessBuilder("powershell.exe",
                "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
                "-EncodedCommand", b64)
                .redirectErrorStream(true)
                .start();
        Thread drain = daemon("cube-voice-ps", () -> {
            try {
                p.getInputStream().transferTo(java.io.OutputStream.nullOutputStream());
            } catch (IOException ignored) {
            }
        });
        drain.start();
        boolean done = p.waitFor(timeoutSec, TimeUnit.SECONDS);
        if (!done) {
            p.destroyForcibly();
            throw new IOException("语音合成超时");
        }
        if (p.exitValue() != 0) {
            throw new IOException("PowerShell 退出码 " + p.exitValue());
        }
    }

    private void playWav(Path wav) {
        try {
            if (clip != null && clip.isOpen()) {
                clip.stop();
                clip.close();
            }
            try (AudioInputStream in = AudioSystem.getAudioInputStream(wav.toFile())) {
                clip = AudioSystem.getClip();
                clip.open(in);
            }
            clip.start();
            while (clip.isRunning()) {
                Thread.sleep(50);
            }
        } catch (Exception e) {
            fireStatus("音频播放失败：" + e.getMessage());
        }
    }

    // ---------------------------------------------------------------- Vosk 指令识别

    public synchronized void startListening() {
        if (listening) return;
        Path modelDir = findModel();
        if (modelDir == null) {
            fireStatus("未找到中文语音模型（D:/cube-dataset/vosk-model-small-cn-0.22），"
                    + "语音指令不可用，请用回车键或「演示」按钮。");
            return;
        }
        listening = true;
        listenThread = daemon("cube-voice-listen", () -> listenLoop(modelDir));
        listenThread.start();
    }

    public synchronized void stopListening() {
        listening = false;
        if (listenThread != null) {
            listenThread.interrupt();
            listenThread = null;
        }
    }

    private Path findModel() {
        for (String c : MODEL_CANDIDATES) {
            Path p = Paths.get(c);
            if (Files.isDirectory(p) && Files.exists(p.resolve("am"))) return p;
        }
        return null;
    }

    private static synchronized Model getModel(Path p) throws IOException {
        if (model == null) {
            model = new Model(p.toString());
        }
        return model;
    }

    private void listenLoop(Path modelDir) {
        Recognizer rec = null;
        TargetDataLine line = null;
        try {
            rec = new Recognizer(getModel(modelDir), 16000.0f);
            rec.setGrammar("[\"下一步\", \"停止\", \"继续\"]");
            line = openMic();
            if (line == null) {
                fireStatus("麦克风不可用，语音指令关闭，请用回车键或「演示」按钮。");
                return;
            }
            fireStatus("语音识别已就绪：说「下一步」执行，说「停止」退出（回车/Esc 也可用）。");
            byte[] buf = new byte[4096];
            boolean down2 = line.getFormat().getSampleRate() > 20000;
            while (listening && !Thread.currentThread().isInterrupted()) {
                int n = line.read(buf, 0, buf.length);
                if (n <= 0) continue;
                if (down2) n = downsample2x(buf, n);
                if (rec.acceptWaveForm(buf, n)) {
                    handleText(rec.getResult());
                } else {
                    String partial = rec.getPartialResult();
                    if (partial != null && !partial.isEmpty()) handleText(partial);
                }
            }
        } catch (Exception e) {
            if (listening) fireStatus("语音识别错误：" + e.getMessage());
        } finally {
            if (line != null) {
                try { line.stop(); } catch (Exception ignored) {}
                line.close();
            }
            if (rec != null) rec.close();
        }
    }

    /** 优先 16kHz（Vosk 标准输入），不支持则 32kHz 录入后 2 倍降采样 */
    private TargetDataLine openMic() {
        try {
            return openLine(16000f);
        } catch (Exception e) {
            try {
                return openLine(32000f);
            } catch (Exception e2) {
                return null;
            }
        }
    }

    private TargetDataLine openLine(float rate) throws Exception {
        AudioFormat f = new AudioFormat(rate, 16, 1, true, false);
        TargetDataLine line = AudioSystem.getTargetDataLine(f);
        line.open(f, 8192);
        line.start();
        return line;
    }

    private int downsample2x(byte[] buf, int n) {
        int out = 0;
        for (int i = 0; i + 3 < n; i += 4) {
            short a = (short) ((buf[i] & 0xFF) | (buf[i + 1] << 8));
            short b = (short) ((buf[i + 2] & 0xFF) | (buf[i + 3] << 8));
            short m = (short) ((a + b) / 2);
            buf[out++] = (byte) (m & 0xFF);
            buf[out++] = (byte) ((m >> 8) & 0xFF);
        }
        return out;
    }

    private void handleText(String json) {
        if (json == null || json.isEmpty()) return;
        CommandListener l = commandListener;
        if (l == null) return;
        String t = json.replace(" ", "");
        if (t.contains("停止") || t.contains("退出")) {
            fireCommand(l, "stop");
        } else if (t.contains("下一步") || t.contains("继续")) {
            fireCommand(l, "next");
        }
    }

    private void fireCommand(CommandListener l, String cmd) {
        if (Platform.isFxApplicationThread()) l.onCommand(cmd);
        else Platform.runLater(() -> l.onCommand(cmd));
    }

    private void fireStatus(String msg) {
        if (status == null) return;
        if (Platform.isFxApplicationThread()) status.onStatus(msg);
        else Platform.runLater(() -> status.onStatus(msg));
    }
}
