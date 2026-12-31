package cube.core;

/** 阶数注册表：目前实现 3 阶；4 阶只需加一个 Order4Spec。 */
public final class CubeOrders {
    private CubeOrders() {}

    public static final CubeOrderSpec ORDER3 = new CubeOrderSpec() {
        @Override public int order() { return 3; }
        @Override public int faceletCount() { return 54; }
        @Override public MoveCodec moveCodec() { return MoveCodec3.INSTANCE; }
        @Override public CubeState newSolved() { return new Cube3(); }
    };

    public static CubeOrderSpec forOrder(int n) {
        if (n == 3) return ORDER3;
        throw new IllegalArgumentException("暂不支持 " + n + " 阶");
    }
}
