import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  DEFAULT_EDIT_PARAMS,
  createEditPreset,
  deleteEditPreset,
  getCategories,
  getImportDriveImages,
  getProductColors,
  listEditPresets,
  listProducts,
  markEditPresetDefault,
  previewImportShot,
  publishAttachedShot,
  publishImportShot,
  releaseImportShot,
  titleFields,
  warmImportShot,
  type Category,
  type CropRect,
  type EditParams,
  type EditPreset,
  type ImportImage,
  type Product,
  type TitleEdit,
} from "../api";
import CropFrame from "./CropFrame";
import { defaultFrame } from "./cropMath";
import { frameIsCurrent } from "./shotReady";
import { CheckIcon, ImageIcon, UploadIcon } from "./icons";
import StorefrontPreview from "./StorefrontPreview";
import { AutoTitleDetailField } from "./TitleDetailField";

const PREVIEW_DEBOUNCE_MS = 450;
const ATTACH_TYPES = ["image/jpeg", "image/png", "image/webp"];
const ATTACH_MAX_BYTES = 25 * 1024 * 1024; // the server enforces the same limit

/** A file attached from this computer. Held only in the browser until Approve. */
type Attached = { id: string; file: File; url: string; name: string };
type Editing =
  | { kind: "drive"; img: ImportImage }
  | { kind: "attached"; item: Attached };
const gridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))",
  gap: "var(--sp-3)",
};

function msg(e: unknown): string {
  const m = e instanceof ApiError ? e.message : String(e);
  return m.replace(/^\d+:\s*/, "");
}

/** Native range wrapped as a labelled field with a live value read-out. */
function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  fmt?: (v: number) => string;
  onChange: (v: number) => void;
}) {
  const { label, value, min, max, step, fmt, onChange } = props;
  return (
    <label className="field mb-0!">
      <span className="flex items-center justify-between text-xs font-semibold text-subtle">
        <span>{label}</span>
        <span className="mono text-ink">{fmt ? fmt(value) : value}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ accentColor: "var(--accent)" }}
      />
    </label>
  );
}

function Toggle(props: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="check" style={{ minHeight: 44 }}>
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <span>{props.label}</span>
    </label>
  );
}

export default function ProductShotsTab() {
  // --- product picker ---
  const [cats, setCats] = useState<Category[]>([]);
  const [category, setCategory] = useState("");
  const [idText, setIdText] = useState("");
  const [products, setProducts] = useState<Product[]>([]);
  const [picking, setPicking] = useState(false);
  const [selected, setSelected] = useState<Product | null>(null);

  // --- images + colours for the selected product ---
  const [images, setImages] = useState<ImportImage[]>([]);
  const [published, setPublished] = useState<Set<string>>(new Set());
  const [colors, setColors] = useState<string[]>([]);
  const [loadingImages, setLoadingImages] = useState(false);
  const [noDriveFolder, setNoDriveFolder] = useState(false);
  const [attached, setAttached] = useState<Attached[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // --- editing one image ---
  const [editing, setEditing] = useState<Editing | null>(null);
  const active = editing?.kind === "drive" ? editing.img : null;
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [frame, setFrame] = useState<CropRect | null>(null);
  // the image whose size `natural` holds, and the params a Drive preview was rendered from
  const [measuredSrc, setMeasuredSrc] = useState<string | null>(null);
  const [previewParamsKey, setPreviewParamsKey] = useState<string | null>(null);
  const [params, setParams] = useState<EditParams>(DEFAULT_EDIT_PARAMS);
  const [color, setColor] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [title, setTitle] = useState<TitleEdit | null>(null);

  // --- presets ---
  const [presets, setPresets] = useState<EditPreset[]>([]);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    getCategories().then(setCats).catch((e) => setError(msg(e)));
    listEditPresets()
      .then((r) => setPresets(r.presets))
      .catch(() => setPresets([]));
  }, []);

  const defaultPreset = useMemo(
    () => presets.find((p) => p.is_default) ?? null,
    [presets],
  );

  const search = useCallback(() => {
    setPicking(true);
    setError(null);
    listProducts({ category, id: idText || undefined, pending: false, limit: 40 })
      .then(setProducts)
      .catch((e) => setError(msg(e)))
      .finally(() => setPicking(false));
  }, [category, idText]);

  // Attachments belong to the product they were attached for; drop them (and
  // their object URLs) whenever the product changes or the tab unmounts.
  const attachedRef = useRef<Attached[]>([]);
  attachedRef.current = attached;
  const dropAttached = useCallback(() => {
    attachedRef.current.forEach((a) => URL.revokeObjectURL(a.url));
    setAttached([]);
  }, []);
  useEffect(() => dropAttached, [dropAttached]);

  const pickProduct = useCallback(
    (p: Product) => {
      setSelected(p);
      setEditing(null);
      setPreview(null);
      setImages([]);
      setPublished(new Set());
      dropAttached();
      setAttachError(null);
      setNoDriveFolder(false);
      setLoadingImages(true);
      setError(null);
      getImportDriveImages(p.productid)
        .then((r) => {
          const flat = [...r.loose, ...r.groups.flatMap((g) => g.images)];
          setImages(flat);
        })
        .catch((e) => {
          // No Drive folder is normal for some products: attaching still works.
          if (e instanceof ApiError && e.status === 404) setNoDriveFolder(true);
          else setError(msg(e));
        })
        .finally(() => setLoadingImages(false));
      getProductColors(p.productid)
        .then((r) => setColors(r.colors))
        .catch(() => setColors([]));
    },
    [dropAttached],
  );

  const addFiles = useCallback((files: File[]) => {
    const ok: Attached[] = [];
    const rejected: string[] = [];
    for (const file of files) {
      if (!ATTACH_TYPES.includes(file.type)) rejected.push(`${file.name}: not a JPEG, PNG or WEBP`);
      else if (file.size > ATTACH_MAX_BYTES) rejected.push(`${file.name}: larger than 25 MB`);
      else ok.push({ id: crypto.randomUUID(), file, url: URL.createObjectURL(file), name: file.name });
    }
    setAttachError(rejected.length ? rejected.join(" · ") : null);
    if (ok.length) setAttached((a) => [...ok, ...a]);
  }, []);

  // Paste an image while the grid is showing.
  useEffect(() => {
    if (!selected || editing) return;
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) {
        e.preventDefault();
        addFiles(files);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [selected, editing, addFiles]);

  const startEditing = (e: Editing) => {
    setEditing(e);
    setPreview(null);
    setNatural(null);
    setFrame(null);
    setMeasuredSrc(null);
    setPreviewParamsKey(null);
    setColor("");
  };

  const openEditor = useCallback(
    (img: ImportImage) => {
      startEditing({ kind: "drive", img });
      warmImportShot(img.id).catch(() => {}); // best-effort: preview still computes on miss
      // default preset auto-applies; otherwise pipeline defaults
      setParams(defaultPreset ? { ...defaultPreset.params } : DEFAULT_EDIT_PARAMS);
    },
    [defaultPreset],
  );

  // An attached image is finished: crop only, never a preset or adjustment.
  const openAttached = (item: Attached) => startEditing({ kind: "attached", item });

  // The image the crop frame shows: the server's edited preview for a Drive
  // photo, the file itself for an attachment.
  const frameSrc = editing?.kind === "attached" ? editing.item.url : preview;

  // Track its pixel size. Rotate/straighten change the shape, which resets the
  // frame; colour changes keep the size and so keep the frame.
  useEffect(() => {
    if (!frameSrc) return;
    let live = true;
    const im = new Image();
    im.onload = () => {
      if (!live) return;
      const { naturalWidth: w, naturalHeight: h } = im;
      // Same update as the new size, so no render pairs it with the old frame.
      if (!natural || natural.w !== w || natural.h !== h) {
        setNatural({ w, h });
        setFrame(defaultFrame(w, h));
      }
      setMeasuredSrc(frameSrc);
    };
    im.src = frameSrc;
    return () => {
      live = false;
    };
  }, [frameSrc]); // natural is only compared here; re-measuring follows the image, not the size

  const frameCurrent = frameIsCurrent({
    isDrive: editing?.kind === "drive",
    frameSrc,
    measuredSrc,
    previewParamsKey,
    paramsKey: JSON.stringify(params),
  });

  // debounced live preview whenever the active image or params change
  const reqId = useRef(0);
  useEffect(() => {
    if (!active) return;
    const id = ++reqId.current;
    const key = JSON.stringify(params);
    setPreviewing(true);
    const t = setTimeout(() => {
      previewImportShot(active.id, params)
        .then((r) => {
          if (id !== reqId.current) return;
          setPreview(r.preview);
          setPreviewParamsKey(key);
        })
        .catch((e) => {
          if (id === reqId.current) setError(msg(e));
        })
        .finally(() => {
          if (id === reqId.current) setPreviewing(false);
        });
    }, PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [active, params]);

  // release the cached cutout when we leave this image (switch/back/unmount)
  useEffect(() => {
    if (!active) return;
    const id = active.id;
    return () => {
      releaseImportShot(id).catch(() => {});
    };
  }, [active]);

  const set = <K extends keyof EditParams>(k: K, v: EditParams[K]) =>
    setParams((p) => ({ ...p, [k]: v }));

  const doPublish = () => {
    if (!selected || !editing || !frame) return;
    setPublishing(true);
    setError(null);
    setNotice(null);
    const common = {
      productid: selected.productid,
      color: color || null,
      crop: frame,
      ...titleFields(title, selected.productid),
    };
    const doneId = editing.kind === "drive" ? editing.img.id : editing.item.id;
    (editing.kind === "drive"
      ? publishImportShot({ ...common, file_id: editing.img.id, params })
      : publishAttachedShot(editing.item.file, common)
    )
      .then((r) => {
        setPublished((s) => new Set(s).add(doneId));
        setNotice(`Published as image #${r.displayorder}.${r.title_warning ? ` ${r.title_warning}` : ""}`);
        // The product stays open, and the saved text is now what the database holds.
        if (!r.title_warning) setTitle((t) => t && { ...t, expected: t.detail, edited: false });
        setEditing(null);
        setPreview(null);
      })
      .catch((e) => setError(msg(e)))
      .finally(() => setPublishing(false));
  };

  const saveAsPreset = () => {
    const name = window.prompt("Preset name")?.trim();
    if (!name) return;
    const makeDefault = window.confirm("Make this the default preset?");
    createEditPreset({ name, params, is_default: makeDefault })
      .then(() => listEditPresets())
      .then((r) => {
        setPresets(r.presets);
        setNotice(`Preset "${name}" saved.`);
      })
      .catch((e) => setError(msg(e)));
  };

  const applyPreset = (id: string) => {
    const p = presets.find((x) => String(x.preset_id) === id);
    if (p) setParams({ ...p.params });
  };

  const removePreset = (id: number) => {
    if (!window.confirm("Delete this preset?")) return;
    deleteEditPreset(id)
      .then(() => listEditPresets())
      .then((r) => setPresets(r.presets))
      .catch((e) => setError(msg(e)));
  };

  const makeDefault = (id: number) => {
    markEditPresetDefault(id)
      .then(() => listEditPresets())
      .then((r) => setPresets(r.presets))
      .catch((e) => setError(msg(e)));
  };

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(280px,340px)_1fr]">
      {/* ---- left: product picker ---- */}
      <aside className="card stack-sm p-4">
        <h2 className="section-label">Product</h2>
        <div className="field">
          <label htmlFor="ps-cat">Category</label>
          <select
            id="ps-cat"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="">All categories</option>
            {cats.map((c) => (
              <option key={c.categoryid} value={c.categoryid}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="ps-id">Product ID</label>
          <input
            id="ps-id"
            value={idText}
            placeholder="optional"
            onChange={(e) => setIdText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && search()}
          />
        </div>
        <button className="btn-primary" onClick={search} disabled={picking}>
          {picking && <span className="spinner" aria-hidden />} Search
        </button>

        <ul className="stack-sm mt-2 max-h-[52vh] overflow-auto" role="list">
          {products.map((p) => {
            const sel = selected?.productid === p.productid;
            return (
              <li key={p.productid}>
                <button
                  type="button"
                  onClick={() => pickProduct(p)}
                  aria-current={sel}
                  className={`flex w-full items-center gap-3 border-l-2 px-3 py-2 text-left ${
                    sel
                      ? "border-l-accent bg-accent-soft"
                      : "border-l-transparent hover:bg-surface-2"
                  }`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-ink">
                      {p.name}
                    </span>
                    <span className="mono block text-xs text-subtle">
                      {p.productid}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
          {!picking && products.length === 0 && (
            <li className="text-sm text-subtle">No products — search above.</li>
          )}
        </ul>
      </aside>

      {/* ---- right: images + editor ---- */}
      <section className="stack">
        {error && (
          <p className="alert alert-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="alert alert-info" role="status" aria-live="polite">
            {notice}
          </p>
        )}

        {!selected && (
          <div className="card flex min-h-[50vh] flex-col items-center justify-center gap-3 p-8 text-center">
            <ImageIcon />
            <h2 className="font-display text-2xl text-ink">Import product shots</h2>
            <p className="max-w-sm text-muted">
              Pick a product to load its Drive photos, clean them up, and publish
              — no AI generation, published after the model mockups.
            </p>
          </div>
        )}

        {selected && !editing && (
          <div className="card stack-sm p-4">
            <div className="toolbar">
              <h2 className="section-label">
                Images · {selected.name}
              </h2>
              {loadingImages && <span className="spinner" aria-hidden />}
            </div>
            {noDriveFolder && (
              <p className="field-hint">No Drive folder for this product — attach an image.</p>
            )}
            {!loadingImages && !noDriveFolder && images.length === 0 && (
              <p className="field-hint">No images found in this product's Drive folder.</p>
            )}
            {attachError && (
              <p className="alert alert-error mb-0!" role="alert">
                {attachError}
              </p>
            )}
            <input
              ref={fileInput}
              type="file"
              accept={ATTACH_TYPES.join(",")}
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                addFiles(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <div style={gridStyle}>
              <button
                type="button"
                className="card stack-sm p-2 text-center"
                style={{ borderStyle: "dashed", borderWidth: 2, cursor: "pointer" }}
                onClick={() => fileInput.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  addFiles(Array.from(e.dataTransfer.files));
                }}
              >
                <span
                  className="flex flex-col items-center justify-center gap-2 text-muted"
                  style={{ aspectRatio: "1 / 1" }}
                >
                  <UploadIcon />
                  <span className="font-medium text-ink">Attach image</span>
                  <span className="text-xs text-subtle">
                    Drop, paste or click
                    <br />
                    JPEG, PNG or WEBP
                  </span>
                </span>
              </button>
              {attached.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="card img-zoom stack-sm p-2 text-left"
                  onClick={() => openAttached(a)}
                  aria-label={`Crop attached ${a.name}`}
                >
                  <div className="img-frame" style={{ aspectRatio: "1 / 1" }}>
                    <img
                      src={a.url}
                      alt={a.name}
                      style={{ width: "100%", height: "100%", objectFit: "cover" }}
                    />
                  </div>
                  <span className="flex items-center justify-between gap-2">
                    <span className="mono truncate text-xs text-subtle">{a.name}</span>
                    {published.has(a.id) ? (
                      <span className="pill pill-done">
                        <CheckIcon size={12} /> done
                      </span>
                    ) : (
                      <span className="pill pill-pending">attached</span>
                    )}
                  </span>
                </button>
              ))}
              {images.map((img) => {
                const done = published.has(img.id);
                return (
                  <button
                    key={img.id}
                    type="button"
                    className="card img-zoom stack-sm p-2 text-left"
                    onClick={() => openEditor(img)}
                    aria-label={`Edit ${img.name}`}
                  >
                    <div className="img-frame" style={{ aspectRatio: "1 / 1" }}>
                      {img.thumbnail_url ? (
                        <img
                          src={img.thumbnail_url}
                          alt={img.name}
                          loading="lazy"
                          style={{ width: "100%", height: "100%", objectFit: "cover" }}
                        />
                      ) : (
                        <span className="text-xs text-subtle">no preview</span>
                      )}
                    </div>
                    <span className="flex items-center justify-between gap-2">
                      <span className="mono truncate text-xs text-subtle">
                        {img.name}
                      </span>
                      {done && (
                        <span className="pill pill-done">
                          <CheckIcon size={12} /> done
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {selected && editing && (
          <div className="grid items-start gap-4 xl:grid-cols-[1fr_320px]">
            {/* crop in the website frame */}
            <div className="card stack-sm p-4">
              <div className="toolbar">
                <div>
                  <h2 className="section-label">
                    Crop · {active ? active.name : editing.kind === "attached" ? editing.item.name : ""}
                  </h2>
                  <span className="mono block text-xs text-subtle">
                    Product ID: {selected.productid}
                    {editing.kind === "attached" && " · attached, no adjustments"}
                  </span>
                </div>
                <button
                  className="btn-ghost"
                  onClick={() => setEditing(null)}
                  aria-label="Back to image list"
                >
                  ← Back
                </button>
              </div>
              {active?.thumbnail_url && (
                <figure className="flex items-center gap-3">
                  <img
                    src={active.thumbnail_url}
                    alt={`Original ${active.name}`}
                    className="img-frame"
                    style={{ width: 72, height: 72, objectFit: "contain" }}
                  />
                  <figcaption className="text-xs text-subtle">
                    Original{previewing ? " · updating edit…" : ""}
                  </figcaption>
                </figure>
              )}
              {measuredSrc && natural && frame ? (
                <CropFrame
                  src={measuredSrc}
                  naturalW={natural.w}
                  naturalH={natural.h}
                  value={frame}
                  onChange={setFrame}
                  label="Website crop frame"
                />
              ) : (
                <div className="img-frame flex items-center justify-center" style={{ aspectRatio: "3 / 4", maxWidth: 420 }}>
                  <span className="spinner" aria-hidden />
                  <span className="sr-only">Loading image…</span>
                </div>
              )}
            </div>

            {/* controls */}
            <div className="card stack-sm p-4">
              {active && (
                <>
                <h2 className="section-label">Adjust</h2>

                {presets.length > 0 && (
                  <div className="field mb-0!">
                    <label htmlFor="ps-preset">Preset</label>
                    <select
                      id="ps-preset"
                      defaultValue=""
                      onChange={(e) => {
                        applyPreset(e.target.value);
                        e.target.value = "";
                      }}
                    >
                      <option value="" disabled>
                        Apply a preset…
                      </option>
                      {presets.map((p) => (
                        <option key={p.preset_id} value={p.preset_id}>
                          {p.name}
                          {p.is_default ? " (default)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="toolbar">
                  <button
                    className="btn-ghost"
                    style={{ minHeight: 44 }}
                    onClick={() =>
                      set("rotate_quarter", ((params.rotate_quarter + 1) % 4) as EditParams["rotate_quarter"])
                    }
                  >
                    ⟳ Rotate 90° ({params.rotate_quarter * 90}°)
                  </button>
                </div>

                <Slider
                  label="Straighten"
                  value={params.straighten_deg}
                  min={-15}
                  max={15}
                  step={0.5}
                  fmt={(v) => `${v}°`}
                  onChange={(v) => set("straighten_deg", v)}
                />
                <Slider
                  label="Brightness"
                  value={params.brightness}
                  min={0.5}
                  max={1.5}
                  step={0.05}
                  fmt={(v) => v.toFixed(2)}
                  onChange={(v) => set("brightness", v)}
                />
                <Slider
                  label="Saturation"
                  value={params.saturation}
                  min={0.5}
                  max={1.5}
                  step={0.05}
                  fmt={(v) => v.toFixed(2)}
                  onChange={(v) => set("saturation", v)}
                />
                <Slider
                  label="Hue"
                  value={params.hue}
                  min={-180}
                  max={180}
                  step={5}
                  fmt={(v) => `${v}°`}
                  onChange={(v) => set("hue", v)}
                />

                <Toggle
                  label="Auto-contrast"
                  checked={params.autocontrast}
                  onChange={(v) => set("autocontrast", v)}
                />
                <Toggle
                  label="White balance"
                  checked={params.white_balance}
                  onChange={(v) => set("white_balance", v)}
                />
                </>
              )}

              {measuredSrc && natural && frame && (
                <StorefrontPreview
                  src={measuredSrc}
                  naturalW={natural.w}
                  naturalH={natural.h}
                  frame={frame}
                  productName={selected.name}
                />
              )}

              {colors.length > 0 && (
                <div className="field mb-0!">
                  <label htmlFor="ps-color">Variant colour</label>
                  <select
                    id="ps-color"
                    value={color}
                    onChange={(e) => setColor(e.target.value)}
                  >
                    <option value="">— no colour —</option>
                    {colors.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <AutoTitleDetailField
                key={selected.productid}
                productid={selected.productid}
                value={title}
                onChange={setTitle}
              />

              <div className="stack-sm mt-2">
                <button
                  className="btn-primary"
                  style={{ minHeight: 44 }}
                  disabled={publishing || !frameCurrent || !frame}
                  onClick={doPublish}
                >
                  {publishing && <span className="spinner" aria-hidden />} Approve &amp;
                  publish
                </button>
                {active && (
                  <button className="btn-ghost" onClick={saveAsPreset}>
                    Save current as preset
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* preset management */}
        {selected && presets.length > 0 && (
          <div className="card stack-sm p-4">
            <h2 className="section-label">Presets</h2>
            <ul className="stack-sm" role="list">
              {presets.map((p) => (
                <li key={p.preset_id} className="toolbar justify-between">
                  <span className="flex items-center gap-2">
                    <strong className="text-ink">{p.name}</strong>
                    {p.is_default && <span className="pill pill-done">default</span>}
                  </span>
                  <span className="toolbar">
                    {!p.is_default && (
                      <button
                        className="btn-ghost"
                        onClick={() => makeDefault(p.preset_id)}
                      >
                        Make default
                      </button>
                    )}
                    <button
                      className="btn-danger"
                      onClick={() => removePreset(p.preset_id)}
                      aria-label={`Delete preset ${p.name}`}
                    >
                      Delete
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
