/**
 * The land under a view's `map` panel: Natural Earth's 1:50m land polygons
 * (public domain, via the world-atlas package), sampled on a 2.5° grid from
 * 85°N to 60°S. One hex string per row of 144 cells, west to east from the
 * date line, a set bit where the cell is mostly land.
 *
 * Built once and committed rather than fetched, for the same reason the
 * dashboard has no CDN stylesheet: a page this runner draws has to draw on a
 * box with no outbound network. Regenerating it is a one-off script (d3-geo's
 * spherical `geoContains` over the polygons — a flat point-in-polygon test
 * gets the rings that cross the date line wrong and stripes the Arctic), and
 * nothing at runtime depends on how it was made.
 */
export const WORLD = {
  /** Degrees per cell, both ways. */
  step: 2.5,
  /** The latitude of the first row's top edge. */
  top: 85,
  cols: 144,
  rows: [
    "000000000000036000000000000000000000",
    "000000002fffffffc0000020800600000000",
    "000000015fdfffff0007c000000380000000",
    "000000ed978fffff80020001e007f801c000",
    "000003c4b7807fff0000000200fffe200000",
    "00e0037ceff03ffe000050041fffffffff00",
    "83fffffefe783ffc0003ff1fffffffffffff",
    "f7fffffffc3e1fc1c007ffffffffffffffff",
    "01ffffffff1c1f01c01fffffffffffffffff",
    "03ffffffe0700600003efffffffffffffffc",
    "01e07fffe07e0000003e7fffffffffff84c0",
    "01803ffff87f00000614fffffffffffe0380",
    "00000ffffeff80000f3fffffffffffff8300",
    "00000fffffffc0000bffffffffffffffc000",
    "000003fffffce00003ffffffffffffff0000",
    "000003ffffff000001fffff7fffffffe0000",
    "000003fffff0000007fbe0effffffffcc000",
    "000003fffff000000f97fff7fffffff08000",
    "000001ffffc000000f02fff7ffffff208000",
    "000001ffffc0000006f81fffffffff130000",
    "000000ffff80000007f003ffffffff0e0000",
    "0000007fff0000000ffeffffffffff800000",
    "0000003fc10000001fffffefffffff800000",
    "0000000f810000003ffffdf1ffffff000000",
    "00000007800000003ffffdfe1ffffe800000",
    "0000000388c000007ffffeff0fe7f8000000",
    "00000003f81000007ffffefe07c3f0800000",
    "00000000fc0000007fffff780781e0800000",
    "000000001e0000007fffffe00301f0000000",
    "00000000063800003fffffb8030170400000",
    "0000000001ff00001ffffff0008100600000",
    "00000000007fc0000ffffff0008082000000",
    "00000000007ff000001fffe00001c6000000",
    "0000000000fff000000fffc000019ec00000",
    "0000000000fffc00000fff800000cec40000",
    "0000000000ffff80000fff0000006297c000",
    "0000000000ffffc00007ff0000003801e000",
    "0000000000ffffc00007ff0000000c019000",
    "00000000007fff800007ff00000000000000",
    "00000000007fff800007ff100000002ec000",
    "00000000003fff800007ff300000007ec000",
    "00000000000fff000007fe300000007fe000",
    "00000000000fff000007fc70000003fff000",
    "00000000000ffc000003fc60000007fff800",
    "00000000001ff8000003f800000007fff800",
    "00000000001ff0000001f800000003fffc00",
    "00000000001ff0000001f000000003fff800",
    "00000000001fe0000001e00000000383f800",
    "00000000001f80000000000000000000f000",
    "00000000003f800000000000000000006002",
    "00000000003e000000000000000000002004",
    "00000000001c000000000000000000000018",
    "000000000038000000000000000000000010",
    "000000000038000000000000000000000000",
    "000000000038000000000000000000000000",
    "000000000008000000000000000000000000",
    "000000000000000000000000000000000000",
    "000000000000000000000000000000000000",
  ],
} as const;
