export interface ImageLabelItem {
  id: string;
  label: string;
  imageUrl?: string;
}

export interface RichLabelImage {
  width: number;
  height: number;
  backgroundColor: { image: string };
}

/**
 * 2026-12-22 教师：归类题各图表里，图片条目只显示图片本身（不显示「条目图片 N」），
 * 文字条目仍显示原文。ECharts 的富文本标签用 backgroundColor.image 画图，
 * zrender 的 SVG 渲染器会把它渲染成 `<image>`。
 *
 * 富文本样式名按条目下标生成（img0、img1…），不把教师可改的 id 拼进样式名。
 */
export function imageRichLabels(items: readonly ImageLabelItem[], size: number) {
  const rich: Record<string, RichLabelImage> = {};
  const tokenById = new Map<string, string>();
  items.forEach((item, index) => {
    if (!item.imageUrl) return;
    const token = `img${index}`;
    rich[token] = { width: size, height: size, backgroundColor: { image: item.imageUrl } };
    tokenById.set(item.id, token);
  });
  const token = (id: string) => tokenById.get(id);
  return {
    rich,
    hasImages: tokenById.size > 0,
    /** 图/节点按 id 取标签：有图只画图，否则用原标签文字。 */
    labelForId: (id: string, fallback: string) => {
      const name = token(id);
      return name ? `{${name}|}` : fallback;
    },
    /** 类目轴按数据下标取标签（axisLabel.formatter 的第二个参数）。 */
    axisFormatter: (value: string, index: number) => {
      const item = items[index];
      if (!item) return value;
      const name = token(item.id);
      return name ? `{${name}|}` : item.label;
    },
  };
}
