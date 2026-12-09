// Loading effect for article images: while an <img> downloads, an img-fx
// pixel mosaic plays in its (already reserved) space, then dissolves into the
// image. The real <img> fades in underneath and the effect is removed, so
// animated GIFs keep playing normally.
import { useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { ImageGeneration, type ImageGenerationHandle } from 'img-fx';

// Glaze ink steps: the site keeps colour for status, so the mosaic is greyscale
const INK = ['#1f1f1f', '#2a2a2a', '#3a3a39', '#4a4a49', '#7f7f7e', '#b3b3b2', '#e9e9e8'];
const CARD_BG = '#161616';
// If the reveal never reaches "visible" (WebGL lost, image failed to decode),
// show the image anyway instead of leaving a shader playing forever.
const FALLBACK_MS = 2500;

function Reveal({ img, onDone }: { img: HTMLImageElement; onDone: () => void }) {
  const ref = useRef<ImageGenerationHandle>(null);
  const finished = useRef(false);

  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    onDone();
  };

  useEffect(() => {
    let fallback: number | undefined;

    const reveal = () => {
      // The handle may not be attached on the very first tick
      requestAnimationFrame(() => ref.current?.triggerReveal({ hold: 'manual' }));
      fallback = window.setTimeout(finish, FALLBACK_MS);
    };

    if (img.complete && img.naturalWidth > 0) reveal();
    else {
      img.addEventListener('load', reveal, { once: true });
      img.addEventListener('error', finish, { once: true });
    }

    return () => {
      img.removeEventListener('load', reveal);
      img.removeEventListener('error', finish);
      window.clearTimeout(fallback);
    };
  }, [img]);

  return (
    <ImageGeneration
      ref={ref}
      preset="pixels-organic"
      theme="dark"
      cardBg={CARD_BG}
      colors={INK}
      images={[img.currentSrc || img.src]}
      onCycle={(e) => {
        if (e.phase === 'visible') finish();
      }}
      style={{ width: '100%', height: '100%' }}
    >
      <div style={{ width: '100%', height: '100%' }} />
    </ImageGeneration>
  );
}

function supportsWebGL() {
  try {
    const canvas = document.createElement('canvas');
    return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

// `images` arrive hidden with the `img-pending` class (see writing/[slug].astro).
// Every path here must eventually remove it, or the image stays invisible.
export function mountImageReveals(images: HTMLImageElement[]) {
  const show = (img: HTMLImageElement) => img.classList.remove('img-pending');

  if (!supportsWebGL()) {
    images.forEach(show);
    return;
  }

  for (const img of images) {
    // Finished downloading while this module loaded: just fade it in
    if (img.complete) {
      show(img);
      continue;
    }
    img.dataset.fx = '1'; // claimed: the page's own load handler leaves it alone

    const frame = document.createElement('span');
    frame.className = 'img-reveal';
    img.replaceWith(frame);
    frame.appendChild(img);
    img.classList.add('img-reveal__img');

    const layer = document.createElement('span');
    layer.className = 'img-reveal__fx';
    layer.setAttribute('aria-hidden', 'true');
    frame.appendChild(layer);

    const root = createRoot(layer);
    root.render(
      <Reveal
        img={img}
        onDone={() => {
          show(img);
          frame.classList.add('is-revealed');
          // Let the cross-fade finish, then drop the WebGL layer entirely
          window.setTimeout(() => {
            root.unmount();
            layer.remove();
          }, 450);
        }}
      />,
    );
  }
}
