import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient


SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

import database
import market_intel
from routes import create_app


def _analysis(symbol: str) -> dict:
    return {
        "symbol": symbol,
        "market": "us-stock",
        "current_price": 62.5,
        "return_5d_pct": 1.2,
        "return_20d_pct": 3.4,
        "moving_averages": {"ma5": 62.0, "ma10": 61.0, "ma20": 60.0, "ma60": 58.0},
        "support_levels": [59.0],
        "resistance_levels": [64.0],
        "distance_to_support_pct": 5.9,
        "distance_to_resistance_pct": 2.4,
        "signal": "hold",
        "signal_score": 2.0,
        "trend_status": "constructive",
        "bullish_factors": ["Momentum improved."],
        "risk_factors": ["Resistance is nearby."],
        "as_of": "2026-08-06",
        "summary": f"{symbol} holds a constructive trend.",
    }


class StockLookupRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        database.DATABASE_URL = ""
        database._SQLITE_DB_PATH = os.path.join(self.tmp.name, "test.db")
        database.init_database()
        market_intel._last_on_demand_build_at = 0.0
        self.client = TestClient(create_app())

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _seed_snapshot(self, symbol: str) -> None:
        analysis = _analysis(symbol)
        created_at = "2026-08-07T00:00:00Z"
        conn = database.get_db_connection()
        cursor = conn.cursor()
        try:
            cursor.execute(
                """
                INSERT INTO stock_analysis_snapshots (
                    symbol, market, analysis_id, current_price, currency, signal,
                    signal_score, trend_status, support_levels_json, resistance_levels_json,
                    bullish_factors_json, risk_factors_json, summary_text, analysis_json, news_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    symbol, "us-stock", f"{symbol}:{created_at}", analysis["current_price"], "USD",
                    analysis["signal"], analysis["signal_score"], analysis["trend_status"],
                    json.dumps(analysis["support_levels"]), json.dumps(analysis["resistance_levels"]),
                    json.dumps(analysis["bullish_factors"]), json.dumps(analysis["risk_factors"]),
                    analysis["summary"], json.dumps(analysis), json.dumps([]), created_at,
                ),
            )
            conn.commit()
        finally:
            conn.close()

    def test_analyze_returns_existing_snapshot(self) -> None:
        self._seed_snapshot("NVDA")

        res = self.client.get("/api/market-intel/stocks/nvda/analyze")

        self.assertEqual(res.status_code, 200)
        payload = res.json()
        self.assertTrue(payload["available"])
        self.assertEqual(payload["symbol"], "NVDA")
        self.assertEqual(payload["signal"], "hold")

    def test_analyze_rejects_invalid_symbol(self) -> None:
        res = self.client.get("/api/market-intel/stocks/1BAD/analyze")
        self.assertEqual(res.status_code, 400)

        res = self.client.get("/api/market-intel/stocks/TOOLONGSYMBOL/analyze")
        self.assertEqual(res.status_code, 400)

    def test_analyze_builds_on_demand_when_snapshot_missing(self) -> None:
        with patch.object(market_intel, "STOCK_ON_DEMAND_BUILD_COOLDOWN_SECONDS", 0.0), \
             patch.object(market_intel, "_build_stock_analysis", return_value=_analysis("KO")) as mock_build, \
             patch.object(market_intel, "_decorate_stock_analysis_with_quote", side_effect=lambda payload: payload), \
             patch.object(market_intel, "ADANOS_API_KEY", ""):
            res = self.client.get("/api/market-intel/stocks/KO/analyze")

        self.assertEqual(res.status_code, 200)
        payload = res.json()
        self.assertTrue(payload["available"])
        self.assertTrue(payload["on_demand"])
        self.assertEqual(payload["symbol"], "KO")
        mock_build.assert_called_once_with("KO")

    def test_analyze_returns_unavailable_when_build_fails(self) -> None:
        with patch.object(market_intel, "STOCK_ON_DEMAND_BUILD_COOLDOWN_SECONDS", 0.0), \
             patch.object(market_intel, "_build_stock_analysis", side_effect=RuntimeError("boom")):
            res = self.client.get("/api/market-intel/stocks/KO/analyze")

        self.assertEqual(res.status_code, 200)
        payload = res.json()
        self.assertFalse(payload["available"])
        self.assertEqual(payload["reason"], "build_failed")

    def test_analyze_is_rate_limited_during_cooldown(self) -> None:
        market_intel._last_on_demand_build_at = time.time()

        with patch.object(market_intel, "STOCK_ON_DEMAND_BUILD_COOLDOWN_SECONDS", 5.0):
            res = self.client.get("/api/market-intel/stocks/KO/analyze")

        self.assertEqual(res.status_code, 429)
        self.assertIn("Retry-After", res.headers)


if __name__ == "__main__":
    unittest.main()
