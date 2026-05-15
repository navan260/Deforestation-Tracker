# Deforestation Detection (NDVI Change)

Detection-first workflow using Google Earth Engine. The app compares NDVI for a
recent time window against the same window last year, then flags deforestation
where NDVI drops below a threshold.

## Files

- `app.py`: FastAPI backend with `/detect` endpoint
- `index.html`: Single-page UI with map-draw rectangle + bbox inputs
- `app.js`: Leaflet map logic + API call
- `style.css`: UI styling
- `requirements.txt`: Python dependencies

## Setup

1. Authenticate Earth Engine on this machine:
   ```bash
   earthengine authenticate
   ```
2. Install Python deps:
   ```bash
   pip install -r requirements.txt
   ```
3. Run the backend:
   ```bash
   uvicorn app:app --reload
   ```
4. Open `index.html` in a browser.

## Notes

- Default map view is centered on Rondônia, Brazil.
- The bbox form overrides the drawn rectangle when filled.
- Use yearly or seasonal windows to reduce noise.
