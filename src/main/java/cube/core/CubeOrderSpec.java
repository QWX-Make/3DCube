package cube.core;

/**
 * “某一阶魔方”的全部阶数相关配置（阶数、面块数、符号系统、新状态工厂）。
 */
public interface CubeOrderSpec {
    int order();
    int faceletCount();
    MoveCodec moveCodec();
    CubeState newSolved();
}
