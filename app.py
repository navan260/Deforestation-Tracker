import os
from contextlib import asynccontextmanager
from datetime import datetime

import ee
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from dotenv import load_dotenv

load_dotenv()

_gee_initialized: bool = False


def init_gee() -> None:
    global _gee_initialized
    if _gee_initialized:
        return
    try:
        project = os.environ.get("EE_PROJECT")
        if project:
            ee.Initialize(project=project)
        else:
            ee.Initialize()
        _gee_initialized = True
    except Exception as exc:
        import traceback
        traceback.print_exc()
        raise HTTPException(
            status_code=500,
            detail=f"Earth Engine not authenticated. Run `earthengine authenticate` in your terminal. Error: {exc}",
        ) from exc


@asynccontextmanager
async def lifespan(application: FastAPI):
    try:
        init_gee()
    except HTTPException:
        pass
    yield


app = FastAPI(title="Deforestation Detection API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class DetectionRequest(BaseModel):
    bbox: list[float] | None = None
    geojson: dict | None = None
    start_date: str
    end_date: str
    prev_start_date: str
    prev_end_date: str
    ndvi_drop_threshold: float = -0.2
    scale_meters: int = 30


def parse_roi(payload: DetectionRequest) -> ee.Geometry:
    if payload.geojson:
        try:
            return ee.Geometry(payload.geojson)
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Invalid GeoJSON ROI") from exc
    if payload.bbox and len(payload.bbox) == 4:
        west, south, east, north = payload.bbox
        return ee.Geometry.Rectangle([west, south, east, north])
    raise HTTPException(status_code=400, detail="Provide geojson or bbox")


def s2_cloud_mask(image: ee.Image) -> ee.Image:
    qa = image.select("QA60")
    cloud_bit_mask = 1 << 10
    cirrus_bit_mask = 1 << 11
    mask = qa.bitwiseAnd(cloud_bit_mask).eq(0).And(qa.bitwiseAnd(cirrus_bit_mask).eq(0))
    return image.updateMask(mask).copyProperties(image, ["system:time_start"])


def get_ndvi_composite(roi: ee.Geometry, start_date: str, end_date: str) -> ee.Image:
    collection = (
        ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
        .filterBounds(roi)
        .filterDate(start_date, end_date)
        .filter(ee.Filter.lte("CLOUDY_PIXEL_PERCENTAGE", 20))
        .map(s2_cloud_mask)
    )

    def to_ndvi(img: ee.Image) -> ee.Image:
        ndvi = img.normalizedDifference(["B8", "B4"]).rename("NDVI")
        return img.addBands(ndvi)

    return collection.map(to_ndvi).median().clip(roi)


@app.post("/detect")
def detect(payload: DetectionRequest):
    init_gee()
    roi = parse_roi(payload)

    recent_img = get_ndvi_composite(roi, payload.start_date, payload.end_date)
    if recent_img.bandNames().size().getInfo() == 0:
        raise HTTPException(
            status_code=404,
            detail=f"No cloud-free imagery found for the recent dates ({payload.start_date} to {payload.end_date}). Try expanding the date range."
        )

    prev_img = get_ndvi_composite(roi, payload.prev_start_date, payload.prev_end_date)
    if prev_img.bandNames().size().getInfo() == 0:
        raise HTTPException(
            status_code=404,
            detail=f"No cloud-free imagery found for the baseline dates ({payload.prev_start_date} to {payload.prev_end_date}). Try expanding the date range."
        )
    
    ndvi_recent = recent_img.select("NDVI")
    ndvi_prev = prev_img.select("NDVI")
    delta = ndvi_recent.subtract(ndvi_prev).rename("NDVI_CHANGE")

    # Remove tiny noisy patches (keep patches >= 5 contiguous pixels)
    deforestation = delta.lt(payload.ndvi_drop_threshold).selfMask()
    pixel_count = deforestation.connectedPixelCount(10)
    deforestation = deforestation.updateMask(pixel_count.gte(5))

    vectors = deforestation.reduceToVectors(
        geometry=roi,
        scale=payload.scale_meters,
        geometryType="polygon",
        eightConnected=False,
        labelProperty="deforest",
        maxPixels=1e9,
        bestEffort=True,
    ).limit(4999)

    geojson = vectors.getInfo()

    # Generate Thumbnails for Frontend
    rgb_vis = {"bands": ["B4", "B3", "B2"], "min": 0, "max": 3000}
    patches_vis = {"palette": ["FF0000"]}
    thumb_args = {"dimensions": 600, "region": roi, "format": "png"}

    try:
        url_before = prev_img.getThumbURL({**rgb_vis, **thumb_args})
        url_after = recent_img.getThumbURL({**rgb_vis, **thumb_args})
        
        # Blend red patches over the 'after' image so it has context
        after_rgb = recent_img.visualize(**rgb_vis)
        patches_rgb = deforestation.visualize(**patches_vis)
        blended = ee.ImageCollection([after_rgb, patches_rgb]).mosaic()
        url_patches = blended.getThumbURL(thumb_args)
    except Exception as e:
        url_before, url_after, url_patches = None, None, None
        print(f"Failed to generate thumbnails: {e}")

    return {
        "generated_at": datetime.utcnow().isoformat() + "Z",
        "ndvi_drop_threshold": payload.ndvi_drop_threshold,
        "feature_collection": geojson,
        "thumbnails": {
            "before": url_before,
            "after": url_after,
            "patches": url_patches
        }
    }


@app.get("/")
def root():
    return {"status": "ok"}
