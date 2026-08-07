import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'

import { API_BASE, formatIntelNumber, formatIntelTimestamp, useLanguage } from './appShared'

const SYMBOL_INPUT_PATTERN = /^[A-Za-z][A-Za-z0-9.\-]{0,9}$/

type LookupStatus = 'idle' | 'loading' | 'building' | 'done' | 'error'
type LookupErrorCode = 'invalid_symbol' | 'rate_limited' | 'unavailable' | 'network'

const SENTIMENT_PLATFORM_LABELS: Record<string, string> = {
  reddit: 'Reddit',
  x: 'X',
  news: 'News',
  polymarket: 'Polymarket'
}

// Stock Lookup Page - enter any US stock symbol and view its latest analysis
export function StockLookupPage() {
  const { language } = useLanguage()
  const [searchParams] = useSearchParams()
  const [inputValue, setInputValue] = useState('')
  const [featuredSymbols, setFeaturedSymbols] = useState<string[]>([])
  const [status, setStatus] = useState<LookupStatus>('idle')
  const [errorCode, setErrorCode] = useState<LookupErrorCode | null>(null)
  const [detail, setDetail] = useState<any | null>(null)
  const [history, setHistory] = useState<any[]>([])
  const [historyExpanded, setHistoryExpanded] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const requestIdRef = useRef(0)

  const runLookup = useCallback(async (rawSymbol: string) => {
    const symbol = rawSymbol.trim().toUpperCase()
    if (!SYMBOL_INPUT_PATTERN.test(symbol)) {
      setStatus('error')
      setErrorCode('invalid_symbol')
      setDetail(null)
      return
    }

    const requestId = ++requestIdRef.current
    setStatus('loading')
    setErrorCode(null)
    setDetail(null)
    setHistory([])
    setHistoryExpanded(false)

    try {
      const latestRes = await fetch(`${API_BASE}/market-intel/stocks/${encodeURIComponent(symbol)}/latest`)
      if (requestId !== requestIdRef.current) return
      if (!latestRes.ok) throw new Error('latest_load_failed')
      const latestData = await latestRes.json()
      if (requestId !== requestIdRef.current) return

      if (latestData?.available) {
        setDetail(latestData)
        setStatus('done')
        return
      }

      // No scheduled snapshot for this symbol - build the analysis on demand.
      setStatus('building')
      const analyzeRes = await fetch(`${API_BASE}/market-intel/stocks/${encodeURIComponent(symbol)}/analyze`)
      if (requestId !== requestIdRef.current) return
      if (analyzeRes.status === 429) {
        setStatus('error')
        setErrorCode('rate_limited')
        return
      }
      if (analyzeRes.status === 400) {
        setStatus('error')
        setErrorCode('invalid_symbol')
        return
      }
      if (!analyzeRes.ok) throw new Error('analyze_failed')
      const analyzeData = await analyzeRes.json()
      if (requestId !== requestIdRef.current) return

      if (analyzeData?.available) {
        setDetail(analyzeData)
        setStatus('done')
      } else {
        setStatus('error')
        setErrorCode('unavailable')
      }
    } catch {
      if (requestId !== requestIdRef.current) return
      setStatus('error')
      setErrorCode('network')
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    fetch(`${API_BASE}/market-intel/stocks/featured?limit=10`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return
        const symbols = (data.items || [])
          .map((item: any) => String(item?.symbol || '').trim().toUpperCase())
          .filter(Boolean)
        setFeaturedSymbols(Array.from(new Set(symbols)))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const initialSymbol = (searchParams.get('symbol') || '').trim().toUpperCase()
  useEffect(() => {
    if (initialSymbol) {
      setInputValue(initialSymbol)
      runLookup(initialSymbol)
    }
  }, [initialSymbol, runLookup])

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (status === 'loading' || status === 'building') return
    runLookup(inputValue)
  }

  const toggleHistory = async () => {
    if (!detail?.symbol) return
    const nextExpanded = !historyExpanded
    setHistoryExpanded(nextExpanded)
    if (!nextExpanded || history.length > 0 || historyLoading) return

    setHistoryLoading(true)
    try {
      const res = await fetch(`${API_BASE}/market-intel/stocks/${encodeURIComponent(detail.symbol)}/history?limit=6`)
      if (res.ok) {
        const data = await res.json()
        setHistory(data.history || [])
      } else {
        setHistory([])
      }
    } catch {
      setHistory([])
    } finally {
      setHistoryLoading(false)
    }
  }

  const errorMessages: Record<LookupErrorCode, { title: string, hint: string }> = {
    invalid_symbol: {
      title: language === 'zh' ? '股票代码格式不正确' : 'Invalid symbol format',
      hint: language === 'zh' ? '请输入美股代码，例如 AAPL、NVDA、BRK.B' : 'Enter a US ticker, e.g. AAPL, NVDA, BRK.B'
    },
    rate_limited: {
      title: language === 'zh' ? '分析服务繁忙' : 'Analysis service is busy',
      hint: language === 'zh' ? '实时分析正在排队，请稍等几秒后重试' : 'On-demand analysis is rate limited. Please retry in a few seconds.'
    },
    unavailable: {
      title: language === 'zh' ? '暂无该股票的分析数据' : 'No analysis available',
      hint: language === 'zh' ? '请确认输入的是有效的美股代码，或试试下方热门标的' : 'Check that this is a valid US ticker, or try a featured symbol below.'
    },
    network: {
      title: language === 'zh' ? '查询失败' : 'Lookup failed',
      hint: language === 'zh' ? '网络或服务暂时不可用，请稍后再试' : 'The service is temporarily unreachable. Please try again later.'
    }
  }

  const renderDetail = () => {
    if (!detail) return null
    const item = detail
    const analysis = item.analysis || {}
    const movingAverages = analysis.moving_averages || {}
    const supportLevels = item.support_levels || analysis.support_levels || []
    const resistanceLevels = item.resistance_levels || analysis.resistance_levels || []
    const bullishFactors = item.bullish_factors || analysis.bullish_factors || []
    const riskFactors = item.risk_factors || analysis.risk_factors || []
    const sentiment = item.adanos_sentiment
    const sentimentSources = sentiment?.available ? (sentiment.sources || []) : []
    const isRealtimeQuote = item.price_source === 'alpha_vantage_time_series_intraday' && !item.price_stale
    const priceStatusLabel = item.price_stale
      ? (language === 'zh' ? '延迟报价' : 'Delayed quote')
      : (language === 'zh' ? '盘中报价' : 'Live quote')
    const priceAsOfLabel = item.price_stale
      ? (language === 'zh' ? '报价时间' : 'Quote as of')
      : (language === 'zh' ? '实时更新' : 'Live as of')

    return (
      <article className="intel-stocks-card intel-main-panel">
        <div className="intel-stock-detail">
          <div className="intel-stock-item-header">
            <div>
              <div className="intel-etf-symbol">{item.symbol}</div>
              <div className="intel-news-item-meta">
                <span>{language === 'zh' ? '上次更新' : 'Last update'}: {formatIntelTimestamp(item.created_at, language)}</span>
              </div>
            </div>
            <div className={`intel-activity-badge ${item.trend_status || 'quiet'}`}>{item.signal}</div>
          </div>
          <div className="intel-stock-price-row">
            <div className="intel-stock-price">${item.current_price}</div>
            <span className={`intel-price-badge ${isRealtimeQuote ? 'live' : 'stale'}`}>{priceStatusLabel}</span>
            {item.on_demand && (
              <span className="intel-chip">{language === 'zh' ? '即时分析' : 'On-demand'}</span>
            )}
          </div>
          <div className="intel-news-item-summary">{item.summary}</div>
          <div className="intel-chip-row">
            <span className="intel-chip">{language === 'zh' ? '评分' : 'Score'} {item.signal_score}</span>
            <span className="intel-chip">{language === 'zh' ? '趋势' : 'Trend'} {item.trend_status}</span>
            {item.price_as_of && (
              <span className={`intel-chip ${item.price_stale ? 'intel-chip-warn' : 'intel-chip-live'}`}>
                {priceAsOfLabel} {formatIntelTimestamp(item.price_as_of, language)}
              </span>
            )}
            {item.price_source && (
              <span className="intel-chip">
                {language === 'zh' ? '报价源' : 'Quote source'} {item.price_source === 'alpha_vantage_time_series_intraday' ? 'Alpha Vantage Intraday' : 'Alpha Vantage Daily'}
              </span>
            )}
            {analysis.as_of && (
              <span className="intel-chip">{language === 'zh' ? '分析基准日' : 'Analysis as of'} {analysis.as_of}</span>
            )}
          </div>

          <div className="intel-stock-metrics-grid">
            <div className="intel-stock-metric-card">
              <span>{language === 'zh' ? '5日收益' : '5d return'}</span>
              <strong>{formatIntelNumber(analysis.return_5d_pct)}%</strong>
            </div>
            <div className="intel-stock-metric-card">
              <span>{language === 'zh' ? '20日收益' : '20d return'}</span>
              <strong>{formatIntelNumber(analysis.return_20d_pct)}%</strong>
            </div>
            <div className="intel-stock-metric-card">
              <span>{language === 'zh' ? '距支撑' : 'To support'}</span>
              <strong>{formatIntelNumber(analysis.distance_to_support_pct)}%</strong>
            </div>
            <div className="intel-stock-metric-card">
              <span>{language === 'zh' ? '距阻力' : 'To resistance'}</span>
              <strong>{formatIntelNumber(analysis.distance_to_resistance_pct)}%</strong>
            </div>
          </div>

          <div className="intel-stock-levels-grid">
            <div className="intel-stock-levels-card">
              <div className="intel-stock-levels-title">{language === 'zh' ? '均线' : 'Moving averages'}</div>
              <div className="intel-stock-levels-list">
                <span className="intel-chip">MA5 {formatIntelNumber(movingAverages.ma5)}</span>
                <span className="intel-chip">MA10 {formatIntelNumber(movingAverages.ma10)}</span>
                <span className="intel-chip">MA20 {formatIntelNumber(movingAverages.ma20)}</span>
                <span className="intel-chip">MA60 {formatIntelNumber(movingAverages.ma60)}</span>
              </div>
            </div>
            <div className="intel-stock-levels-card">
              <div className="intel-stock-levels-title">{language === 'zh' ? '关键价位' : 'Key levels'}</div>
              <div className="intel-stock-levels-list">
                {supportLevels.slice(0, 2).map((level: number, index: number) => (
                  <span key={`${item.symbol}-support-${index}`} className="intel-chip">
                    {language === 'zh' ? '支撑' : 'Support'} {formatIntelNumber(level)}
                  </span>
                ))}
                {resistanceLevels.slice(0, 2).map((level: number, index: number) => (
                  <span key={`${item.symbol}-resistance-${index}`} className="intel-chip">
                    {language === 'zh' ? '阻力' : 'Resistance'} {formatIntelNumber(level)}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="intel-factors-grid">
            <div className="intel-factor-card">
              <div className="intel-factor-title">{language === 'zh' ? '看多因素' : 'Bullish factors'}</div>
              {bullishFactors.length > 0 ? (
                <ul className="intel-factor-list">
                  {bullishFactors.map((factor: string) => (
                    <li key={`${item.symbol}-bullish-${factor}`}>{factor}</li>
                  ))}
                </ul>
              ) : (
                <div className="intel-empty-inline">{language === 'zh' ? '暂无明显看多因素。' : 'No clear bullish factors.'}</div>
              )}
            </div>
            <div className="intel-factor-card intel-factor-card-risk">
              <div className="intel-factor-title">{language === 'zh' ? '风险因素' : 'Risk factors'}</div>
              {riskFactors.length > 0 ? (
                <ul className="intel-factor-list">
                  {riskFactors.map((factor: string) => (
                    <li key={`${item.symbol}-risk-${factor}`}>{factor}</li>
                  ))}
                </ul>
              ) : (
                <div className="intel-empty-inline">{language === 'zh' ? '暂无明显风险因素。' : 'No clear risk factors.'}</div>
              )}
            </div>
          </div>

          {sentimentSources.length > 0 && (
            <div className="intel-stock-levels-card stock-lookup-sentiment-card">
              <div className="intel-stock-levels-title">{language === 'zh' ? '社区情绪' : 'Social sentiment'}</div>
              <div className="intel-stock-metrics-grid">
                {sentimentSources.slice(0, 4).map((source: any) => (
                  <div key={`${item.symbol}-sentiment-${source.platform}`} className="intel-stock-metric-card">
                    <span>{SENTIMENT_PLATFORM_LABELS[source.platform] || source.platform}</span>
                    <strong>{source.trend || formatIntelNumber(source.sentiment_score)}</strong>
                  </div>
                ))}
              </div>
            </div>
          )}

          <button type="button" className="intel-history-toggle" onClick={toggleHistory}>
            {historyExpanded
              ? (language === 'zh' ? '收起历史' : 'Hide history')
              : (language === 'zh' ? '展开历史' : 'Show history')}
          </button>
          {historyExpanded && (
            <div className="intel-history-panel">
              {historyLoading ? (
                <div className="intel-empty-inline">
                  {language === 'zh' ? '正在加载历史快照...' : 'Loading history snapshots...'}
                </div>
              ) : history.length > 0 ? (
                <div className="intel-history-list">
                  {history.map((entry: any) => (
                    <div key={entry.analysis_id} className="intel-history-item">
                      <div className="intel-history-item-header">
                        <span>{formatIntelTimestamp(entry.created_at, language)}</span>
                        <span className={`intel-activity-badge ${entry.trend_status || 'quiet'}`}>{entry.signal}</span>
                      </div>
                      <div className="intel-chip-row">
                        <span className="intel-chip">{language === 'zh' ? '评分' : 'Score'} {entry.signal_score}</span>
                        <span className="intel-chip">{language === 'zh' ? '趋势' : 'Trend'} {entry.trend_status}</span>
                        {entry.analysis?.return_5d_pct !== undefined && (
                          <span className="intel-chip">{language === 'zh' ? '5日收益' : '5d return'} {formatIntelNumber(entry.analysis?.return_5d_pct)}%</span>
                        )}
                        {entry.analysis?.return_20d_pct !== undefined && (
                          <span className="intel-chip">{language === 'zh' ? '20日收益' : '20d return'} {formatIntelNumber(entry.analysis?.return_20d_pct)}%</span>
                        )}
                      </div>
                      <div className="intel-news-item-summary">{entry.summary}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="intel-empty-inline">
                  {language === 'zh' ? '暂无历史快照。' : 'No historical snapshots yet.'}
                </div>
              )}
            </div>
          )}
        </div>
      </article>
    )
  }

  return (
    <div className="intel-page">
      <section className="intel-hero">
        <h1 className="intel-title">
          {language === 'zh' ? '输入股票，查看实时智能分析' : 'Look up any stock, get instant analysis'}
        </h1>
        <p className="stock-lookup-subtitle">
          {language === 'zh'
            ? '输入美股代码（如 AAPL、NVDA），即可查看价格、趋势、关键价位与多空因素；热门标的有定时快照，其他代码可即时生成分析。'
            : 'Enter a US ticker (e.g. AAPL, NVDA) to see price, trend, key levels, and bull/bear factors. Featured symbols have scheduled snapshots; any other symbol can be analyzed on demand.'}
        </p>
      </section>

      <section className="intel-section">
        <article className="intel-stocks-card stock-lookup-card">
          <form className="stock-lookup-form" onSubmit={handleSubmit}>
            <input
              className="form-input stock-lookup-input"
              type="text"
              inputMode="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={10}
              placeholder={language === 'zh' ? '输入股票代码，如 AAPL' : 'Enter a symbol, e.g. AAPL'}
              value={inputValue}
              onChange={(event) => setInputValue(event.target.value)}
              aria-label={language === 'zh' ? '股票代码' : 'Stock symbol'}
            />
            <button
              type="submit"
              className="btn btn-primary stock-lookup-submit"
              disabled={status === 'loading' || status === 'building' || !inputValue.trim()}
            >
              {status === 'building'
                ? (language === 'zh' ? '分析中...' : 'Analyzing...')
                : (language === 'zh' ? '查询' : 'Look up')}
            </button>
          </form>

          {featuredSymbols.length > 0 && (
            <div className="stock-lookup-quick-picks">
              <span className="stock-lookup-quick-label">
                {language === 'zh' ? '热门标的' : 'Featured'}
              </span>
              {featuredSymbols.map((symbol) => (
                <button
                  key={symbol}
                  type="button"
                  className={`stock-lookup-chip ${detail?.symbol === symbol ? 'active' : ''}`}
                  onClick={() => {
                    setInputValue(symbol)
                    runLookup(symbol)
                  }}
                >
                  {symbol}
                </button>
              ))}
            </div>
          )}
        </article>

        {status === 'idle' && (
          <div className="intel-empty-card stock-lookup-status-card">
            <div className="empty-title">
              {language === 'zh' ? '从上方输入股票代码开始查询' : 'Start by entering a stock symbol above'}
            </div>
          </div>
        )}

        {(status === 'loading' || status === 'building') && (
          <div className="intel-empty-card stock-lookup-status-card">
            <div className="loading"><div className="spinner"></div></div>
            <div className="text-muted" style={{ marginTop: '12px' }}>
              {status === 'building'
                ? (language === 'zh'
                  ? `正在为 ${inputValue.trim().toUpperCase()} 即时生成技术分析...`
                  : `Building a fresh technical analysis for ${inputValue.trim().toUpperCase()}...`)
                : (language === 'zh' ? '正在查询...' : 'Looking up...')}
            </div>
          </div>
        )}

        {status === 'error' && errorCode && (
          <div className="intel-empty-card stock-lookup-status-card">
            <div className="empty-title">{errorMessages[errorCode].title}</div>
            <div className="text-muted">{errorMessages[errorCode].hint}</div>
          </div>
        )}

        {status === 'done' && renderDetail()}
      </section>
    </div>
  )
}
