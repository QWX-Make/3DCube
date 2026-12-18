import java.util.*;
import min2phase.Search;

public class CubeDemo {
    static final int[] MIN2PHASE_FACE_INDEX = {0, 5, 2, 1, 4, 3};
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);

        System.out.println("顺序：上U 下D 前F 后B 左L 右R");
        System.out.println("颜色字母：W白 Y黄 R红 O橙 B蓝 G绿");

        String[] raw = new String[54];
        for (int i = 0; i < 54; i++) {
            if (!sc.hasNext()) {
                System.out.println("输入不足 54 个颜色。");
                return;
            }
            raw[i] = sc.next().toUpperCase();
        }

        String[][] faces = new String[6][9];
        for (int f = 0; f < 6; f++) {
            for (int i = 0; i < 9; i++) {
                faces[f][i] = raw[f * 9 + i];
            }
        }

        String[] center = new String[6];
        Set<String> used = new HashSet<>();
        for (int f = 0; f < 6; f++) {
            String c = faces[f][4];
            if (used.contains(c)) {
                System.out.println("错误：中心块颜色 " + c + " 重复了，每个面的中心块颜色必须不同。");
                return;
            }
            used.add(c);
            center[f] = c;
        }

        Map<String, Character> colorToChar = new HashMap<>();
        colorToChar.put(center[0], 'U');
        colorToChar.put(center[1], 'D');
        colorToChar.put(center[2], 'F');
        colorToChar.put(center[3], 'B');
        colorToChar.put(center[4], 'L');
        colorToChar.put(center[5], 'R');

        StringBuilder sb = new StringBuilder(54);
        for (int mpFace = 0; mpFace < 6; mpFace++) {
            int srcFace = MIN2PHASE_FACE_INDEX[mpFace];
            for (int i = 0; i < 9; i++) {
                Character ch = colorToChar.get(faces[srcFace][i]);
                if (ch == null) {
                    System.out.println("错误：颜色 " + faces[srcFace][i] + " 不是任何一个面的中心块颜色。");
                    return;
                }
                sb.append(ch);
            }
        }
        String cubeString = sb.toString();
        System.out.println("min2phase 输入字符串: " + cubeString);
        if (cubeString.equals("UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB")) {
            System.out.println("魔方已还原，无需转动。");
            return;
        }

        System.out.println("开始搜索还原步骤...");
        long start = System.currentTimeMillis();
        String result = new Search().solution(cubeString, 21, 100000000, 10000, 0);
        long end = System.currentTimeMillis();

        System.out.println("还原步骤: " + result);
        System.out.println("耗时: " + (end - start) + "ms");
    }
}