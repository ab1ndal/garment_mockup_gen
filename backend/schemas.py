# backend/schemas.py
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_DRAFT_NOTE_CHARS = 500


class CategoryOut(BaseModel):
    categoryid: str
    name: str


class ProductOut(BaseModel):
    productid: str
    name: str
    categoryid: str | None = None
    category_name: str | None = None
    base_mockup: bool = False
    producturl: str | None = None


class ProductImage(BaseModel):
    id: str
    name: str
    mime_type: str
    thumbnail_url: str


class ProductImageGroup(BaseModel):
    """A variant subfolder and its images."""
    id: str
    name: str
    images: list[ProductImage]


class ProductImages(BaseModel):
    """Source images for a product: loose (top-level) + per-subfolder variant groups."""
    loose: list[ProductImage]
    groups: list[ProductImageGroup]


class PromptOut(BaseModel):
    prompt_id: int
    categoryid: str
    label: str
    body: str
    is_default: bool


class PromptCreate(BaseModel):
    categoryid: str
    label: str
    body: str
    is_default: bool = False


class PromptUpdate(BaseModel):
    label: str | None = None
    body: str | None = None
    is_default: bool | None = None


class RefineRequest(BaseModel):
    instruction: str
    categoryid: str | None = None
    kind: Literal["image", "video"] = "image"


class RefineResponse(BaseModel):
    refined: str


class GenerateRequest(BaseModel):
    productid: str
    prompt: str
    image_ids: list[str] = []
    model: str | None = None
    resolution: str | None = None
    aspect_ratio: str | None = None
    color: str | None = None
    refine_image_b64: str | None = None   # prior output, included as an extra reference on refine


class VideoGenerateRequest(BaseModel):
    productid: str
    prompt: str
    image_url: str | None = None   # supabase mockup URL to animate; else resolved by color
    color: str | None = None
    model: str | None = None
    resolution: str | None = None
    aspect_ratio: str | None = None
    duration: int | None = None


class VideoJobResponse(BaseModel):
    job_id: str
    status: str               # pending | running | done | error
    detail: str | None = None


class GeneratePreview(BaseModel):
    status: str
    detail: str
    image_b64: str


class GenerateUploadPreview(BaseModel):
    status: str
    detail: str
    image_b64: str
    mime_type: str


class GenerateResponse(BaseModel):
    status: str
    detail: str
    image_url: str | None = None
    variation_id: int | None = None


class TitleDetailFields(BaseModel):
    """What a publish request carries from the title detail field. Checked in the
    route, not here, because a bad title must not block the image."""
    title_detail: str | None = None
    # The value the screen loaded, so a save cannot replace a newer one.
    expected_title_detail: str | None = None
    # True only when the reviewer typed or chose the text. An AI draft alone never
    # replaces a detail that is already there.
    title_detail_edited: bool = False


class TitleCurrentOut(BaseModel):
    title_detail: str | None
    display_title: str | None


class TitlePreviewOut(BaseModel):
    title: str
    duplicate: bool


class ApproveResponse(BaseModel):
    status: str
    detail: str
    image_url: str
    variation_id: int | None = None
    title_warning: str | None = None


class ApproveExistingRequest(TitleDetailFields):
    """Publish an already-made Drive mockup as a generation (no AI call)."""
    productid: str
    file_id: str
    color: str | None = None
    theme_name: str | None = None
    aspect_ratio: str | None = None
    remove_watermark: bool = False


class BackfillItem(BaseModel):
    productid: str | None
    product_name: str | None
    alpha: str | None
    file_id: str
    filename: str
    thumbnail_url: str | None
    unknown_product: bool
    categoryid: str | None = None


class BackfillItemsResponse(BaseModel):
    total: int            # full count for the requested status and category (drives the pager)
    offset: int
    limit: int
    items: list[BackfillItem]


class BackfillCountsResponse(BaseModel):
    counts: dict[str, int]   # {status: count} for each sub-tab


class BackfillCategoryCountsResponse(BaseModel):
    counts: dict[str, dict[str, int]]   # {status: {categoryid: count}}


class TagPick(BaseModel):
    group: str
    value: str
    source: str  # "ai_reviewed" (kept from the AI) or "manual" (added by the reviewer)
    confidence: float | None = None


class ReviewedCopyFields(TitleDetailFields):
    """The text a reviewer approves along with an image."""
    # Present only when the reviewer has a description draft open: it is saved
    # after the image publishes, if the product's description and review stamp
    # still equal the values the panel loaded.
    # Length is checked in the route, not here: an over-long draft must not
    # block the image approval.
    description: str | None = None
    expected_description: str | None = None
    expected_reviewed_at: str | None = None
    # True only when the reviewer typed or chose the text. An AI draft alone never
    # replaces a description a person wrote.
    description_edited: bool = False
    # The reviewer's complete tag set, sent with a description draft. Saved only
    # if the description saved. Fields are checked in the route for the same
    # reason as the description length: bad tags must not block the image.
    tags: list[TagPick] | None = None


class BackfillApproveRequest(ReviewedCopyFields):
    file_id: str
    productid: str
    color: str | None = None
    theme_name: str | None = None
    aspect_ratio: str | None = None
    remove_watermark: bool = False


class BackfillDescription(BaseModel):
    description: str | None
    description_source: str | None
    description_reviewed_at: str | None
    # False when a person wrote the text, so an AI draft is only offered, not filled in.
    replaceable: bool


class CopyDraftRequest(BaseModel):
    use_originals: bool = True
    use_mockup: bool = True
    note: str | None = Field(default=None, max_length=MAX_DRAFT_NOTE_CHARS)
    # The reviewer asked: Retry a failure, or pay for a fresh draft over a good one.
    force: bool = False


class ProposedTagOut(BaseModel):
    group: str
    value: str
    confidence: float | None


class CopyDraftOut(BaseModel):
    """A product's AI draft. Status is queued, drafting, ready or failed, or
    not_needed (people wrote the text) or unavailable (migration not applied)."""
    status: str
    id: int | None = None
    source_card: str | None = None
    error: str | None = None
    description: str | None = None
    includes: str = ""
    uncertain: list[str] = []
    conflicts: list[str] = []
    tags: list[ProposedTagOut] = []
    title_detail: str = ""
    title_detail_note: str = ""
    colour_mismatch: str = ""


class CardCopyOut(BaseModel):
    """What one-click Accept on a Batch card would approve. Accept may publish only
    when ``can_accept``; otherwise it opens Review."""
    can_accept: bool
    # Set when Accept would save this draft. None when people wrote all of it.
    draft_id: int | None = None
    title: str | None = None
    description: str | None = None
    colour_mismatch: str = ""
    duplicate: bool = False


class TagValue(BaseModel):
    value: str
    label: str


class TagGroupOut(BaseModel):
    group: str
    label: str
    single: bool
    values: list[TagValue]


class TagOut(BaseModel):
    group: str
    value: str
    source: str
    confidence: float | None


class BackfillTags(BaseModel):
    family: str | None
    groups: list[TagGroupOut]
    current: list[TagOut]


class BackfillFlagRequest(BaseModel):
    file_id: str
    productid: str | None = None


class BackfillEditRequest(BaseModel):
    file_id: str
    productid: str | None = None
    comment: str | None = None


# --- batch generate ---

class BatchEnqueueRequest(BaseModel):
    category: str | None = None
    count: int = Field(ge=1, le=100)
    model: str | None = None
    resolution: str | None = None
    aspect_ratio: str | None = None


class BatchSkip(BaseModel):
    productid: str
    reason: str


class BatchEnqueueResponse(BaseModel):
    batch_id: str
    queued: int
    skipped: list[BatchSkip]


class BatchItemOut(BaseModel):
    id: int
    productid: str
    product_name: str | None
    color: str | None
    status: str
    image_ids: list[str]
    storage_path: str | None
    generated_thumb_url: str | None
    error: str | None
    copy_preview: CardCopyOut | None = None


class BatchItemsResponse(BaseModel):
    total: int
    offset: int
    limit: int
    items: list[BatchItemOut]


class BatchCountsResponse(BaseModel):
    counts: dict[str, int]


class BatchCategorySummaryOut(BaseModel):
    categoryid: str
    name: str | None
    unpublished: int          # products with no published mockup (incl. failed / never-queued)
    ready: int                # cards awaiting review
    queued: int               # cards queued or generating


class BatchCategorySummaryResponse(BaseModel):
    categories: list[BatchCategorySummaryOut]


class BatchActionResponse(BaseModel):
    status: str
    warning: str | None = None


class BatchAcceptRequest(ReviewedCopyFields):
    color: str | None = None
    theme_name: str | None = None
    aspect_ratio: str | None = None
    # One-click Accept: the draft the card showed. If it is no longer the product's
    # ready draft the reviewer was looking at old text, so nothing publishes.
    approve_draft_id: int | None = None


class BatchEditRequest(BaseModel):
    prompt_note: str | None = None
    image_ids: list[str] | None = None


# --- product-shot import + edit presets ---

class EditParamsModel(BaseModel):
    rotate_quarter: int = Field(default=0, ge=0, le=3)
    straighten_deg: float = Field(default=0.0, ge=-15.0, le=15.0)
    autocontrast: bool = True
    white_balance: bool = False
    brightness: float = Field(default=1.0, ge=0.5, le=1.5)
    saturation: float = Field(default=1.0, ge=0.5, le=1.5)
    hue: float = Field(default=0.0, ge=-180.0, le=180.0)


class ImportImage(BaseModel):
    id: str
    name: str
    mime_type: str | None = None
    thumbnail_url: str | None = None


class ImportGroup(BaseModel):
    id: str
    name: str
    images: list[ImportImage]


class ImportDriveImagesResponse(BaseModel):
    loose: list[ImportImage]
    groups: list[ImportGroup]


class PreviewRequest(BaseModel):
    file_id: str
    params: EditParamsModel = EditParamsModel()


class WarmRequest(BaseModel):
    file_id: str


class ReleaseRequest(BaseModel):
    file_id: str


class PreviewResponse(BaseModel):
    preview: str            # data:image/png;base64,...


class CropModel(BaseModel):
    """A 3:4 frame as fractions of the image; may extend past it when zoomed
    out. Checked against the real image size in ``crop_frame.validate_frame``."""
    model_config = ConfigDict(allow_inf_nan=False)
    x: float
    y: float
    w: float = Field(gt=0)
    h: float = Field(gt=0)


class ImportPublishRequest(TitleDetailFields):
    productid: str
    file_id: str
    color: str | None = None
    params: EditParamsModel = EditParamsModel()
    crop: CropModel | None = None


class ImportPublishResponse(BaseModel):
    image_url: str
    displayorder: int
    title_warning: str | None = None


class PresetModel(BaseModel):
    preset_id: int
    name: str
    params: EditParamsModel
    is_default: bool


class PresetsResponse(BaseModel):
    presets: list[PresetModel]


class CreatePresetRequest(BaseModel):
    name: str
    params: EditParamsModel
    is_default: bool = False
