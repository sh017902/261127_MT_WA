"""Flask web application for responsive Korea railway buffer & continuous train simulation."""

from __future__ import annotations

from flask import Flask, jsonify, render_template, request

from railway_engine import DEFAULT_BUFFER_DISTANCE, build_railway_payload

app = Flask(__name__)
app.config["JSON_AS_ASCII"] = False


@app.route("/")
def index() -> str:
    """Render the responsive railway monitoring web app."""
    return render_template("index.html", default_buffer=DEFAULT_BUFFER_DISTANCE)


@app.route("/api/railway-data")
def api_railway_data():
    """Return GeoJSON buffer layers, railway lines, stats, and train seed data."""
    raw_buffer = request.args.get("buffer", default=DEFAULT_BUFFER_DISTANCE, type=int)
    buffer_distance = raw_buffer if raw_buffer is not None else DEFAULT_BUFFER_DISTANCE
    payload = build_railway_payload(buffer_distance=buffer_distance)
    return jsonify(payload)


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=True)
