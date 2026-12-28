const SHAPE_TAGS = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const SVG_TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!(?:[^>"'[]|"[^"]*"|'[^']*'|\[[\s\S]*?\])*>|<(\/?)([A-Za-z_][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTR = /(^|\s)([A-Za-z_:][\w:.-]*)(\s*=\s*)(?:"([^"]*)"|'([^']*)')/g;
const SCALE_CALL = /(?<![\w-])scale\s*\(\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?:[\s,]+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?))?\s*\)/g;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function transformScale(value) {
  let factor = 1;
  for (const match of value.matchAll(SCALE_CALL)) {
    const x = Number(match[1]);
    const y = match[2] === undefined ? x : Number(match[2]);
    factor *= Math.max(Math.abs(x), Math.abs(y));
  }
  return factor;
}

export function normalizeSlideStrokes(svg) {
  const stack = [1];
  return svg.replace(SVG_TOKEN, (match, closing, tag, attrs) => {
    if (!tag) return match;
    if (closing) {
      if (tag === 'g' && stack.length > 1) stack.pop();
      return match;
    }
    if (tag === 'g') {
      if (!/\/\s*$/.test(attrs)) {
        let scale = stack.at(-1);
        for (const attr of attrs.matchAll(ATTR)) {
          if (attr[2] === 'transform') scale *= transformScale(attr[4] ?? attr[5]);
        }
        stack.push(scale);
      }
      return match;
    }
    const scale = stack.at(-1);
    if (!(Number.isFinite(scale) && scale > 10) || !SHAPE_TAGS.has(tag)) return match;
    const nextAttrs = attrs.replace(ATTR, (attr, lead, name, eq, dq, sq) => {
      if (name !== 'stroke-width') return attr;
      const raw = dq ?? sq;
      const trimmed = raw.trim();
      if (!NUMBER.test(trimmed)) return attr;
      const width = Number(trimmed);
      if (!(width * scale > 10)) return attr;
      const quote = dq !== undefined ? '"' : "'";
      return `${lead}${name}${eq}${quote}${width / scale}${quote}`;
    });
    return nextAttrs === attrs ? match : `<${tag}${nextAttrs}>`;
  });
}
