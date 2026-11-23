import type { Crop } from '@shared/book';

/**
 * A photo filling its box: `object-fit: cover` positioned on the crop's focal point and scaled by its zoom
 * around that same point. An `<img>` (not a CSS background) so the print route can await `img.decode()`.
 * EXIF orientation is left to the browser (`image-orientation: from-image`, Chromium's default).
 */
export default function CroppedPhoto({ src, crop }: { src: string; crop: Crop }) {
  const pos = `${pct(crop.focalX)} ${pct(crop.focalY)}`;
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      decoding="async"
      style={{
        display: 'block',
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        objectPosition: pos,
        transform: `scale(${crop.zoom})`,
        transformOrigin: pos,
        userSelect: 'none',
      }}
    />
  );
}

const pct = (v: number) => `${Math.round(v * 10000) / 100}%`;
