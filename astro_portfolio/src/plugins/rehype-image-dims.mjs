// Adds width/height (read from the file in /public), loading="lazy" and
// decoding="async" to every local <img> in Markdown content.
//
// The width/height pair lets the browser reserve the image's space before it
// downloads, so text doesn't jump as images arrive. Remote images and images
// that already declare a size are left alone.
import path from 'node:path';
import sharp from 'sharp';

const PUBLIC_DIR = path.resolve('public');
const cache = new Map();

async function dimensions(src) {
  if (!cache.has(src)) {
    const file = path.join(PUBLIC_DIR, decodeURI(src.split(/[?#]/)[0]));
    cache.set(
      src,
      sharp(file)
        .metadata()
        // For animated images `height` is one frame's height
        .then((m) => (m.width && m.height ? { width: m.width, height: m.pageHeight ?? m.height } : null))
        .catch(() => null),
    );
  }
  return cache.get(src);
}

function collectImages(node, out) {
  if (node.type === 'element' && node.tagName === 'img') out.push(node);
  for (const child of node.children ?? []) collectImages(child, out);
  return out;
}

export default function rehypeImageDims() {
  return async (tree) => {
    const images = collectImages(tree, []);
    await Promise.all(
      images.map(async (img) => {
        const p = img.properties ?? (img.properties = {});
        p.loading ??= 'lazy';
        p.decoding ??= 'async';

        const src = typeof p.src === 'string' ? p.src : '';
        if (!src.startsWith('/') || src.startsWith('//') || (p.width && p.height)) return;

        const dims = await dimensions(src);
        if (dims) {
          p.width = dims.width;
          p.height = dims.height;
        }
      }),
    );
  };
}
