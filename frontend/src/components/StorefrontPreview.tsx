import { imageStyle, zoomOf, type CropRect } from "./cropMath";

// Storefront BlurFillImage: object-cover scale-125 blur-2xl opacity-80 over
// bg-storefront-cream. The server bakes the same fill (crop_frame.py), with the
// blur at 10% of the frame width, so this preview matches the published image.
const CREAM = "#FAFAF9";
const FILL_BLUR = 0.1;

/** A photo shown through a 3:4 frame `width` px wide, blur-filled when zoomed out. */
export function FramedImage(props: {
  src: string;
  naturalW: number;
  naturalH: number;
  frame: CropRect;
  width: number;
}) {
  const { src, naturalW, naturalH, frame, width } = props;
  const pos = imageStyle(frame, width, naturalW, naturalH);
  const filled = zoomOf(frame, naturalW, naturalH) < 1;
  return (
    <div
      style={{
        position: "relative",
        width,
        aspectRatio: "3 / 4",
        overflow: "hidden",
        background: CREAM,
      }}
    >
      {filled && (
        <img
          src={src}
          alt=""
          aria-hidden
          draggable={false}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
            transform: "scale(1.25)",
            filter: `blur(${width * FILL_BLUR}px)`,
            opacity: 0.8,
          }}
        />
      )}
      <img
        src={src}
        alt=""
        aria-hidden
        draggable={false}
        style={{
          position: "absolute",
          maxWidth: "none",
          width: pos.width,
          height: pos.height,
          left: pos.left,
          top: pos.top,
        }}
      />
    </div>
  );
}

/** How the framed photo will look on a product card and on the product page. */
export default function StorefrontPreview(props: {
  src: string;
  naturalW: number;
  naturalH: number;
  frame: CropRect;
  productName: string;
}) {
  const { productName, ...img } = props;
  return (
    <section className="stack-sm" aria-labelledby="sf-preview-h">
      <h3 id="sf-preview-h" className="section-label">
        On the website
      </h3>
      <p className="sr-only">
        Preview of this photo as a product card and as the main product page
        image, cropped exactly as framed.
      </p>
      <div className="flex flex-wrap items-start gap-3" aria-hidden>
        <figure className="stack-sm">
          <div className="border border-[var(--border)] bg-white">
            <FramedImage {...img} width={140} />
            <div className="p-2" style={{ width: 140 }}>
              <span className="block truncate text-xs font-medium text-ink">
                {productName.replace(/-/g, " ")}
              </span>
              <span className="block text-xs text-subtle">₹ —</span>
            </div>
          </div>
          <figcaption className="text-xs text-subtle">Product card</figcaption>
        </figure>
        <figure className="stack-sm">
          <FramedImage {...img} width={200} />
          <figcaption className="text-xs text-subtle">Product page</figcaption>
        </figure>
      </div>
    </section>
  );
}
