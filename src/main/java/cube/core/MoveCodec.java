package cube.core;

import java.util.List;

/** 一个阶数自己的公式符号系统：token <-> Move，以及“公式按键”的清单。 */
public interface MoveCodec {
    Move parse(String token);

    String format(Move move);

    /** 该阶的基础公式按键（顺序固定，UI 直接拿来生成按钮） */
    List<String> basicTokens();
}
