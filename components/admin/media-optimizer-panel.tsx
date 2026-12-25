'use client'

import { useState } from 'react'
import { Gauge, Wand2 } from 'lucide-react'
import { optimizeExistingMedia, type OptimizeProgress, type OptimizeReport } from '@/lib/media-optimizer'

function formatMegabytes(bytes: number) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export default function MediaOptimizerPanel() {
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<OptimizeProgress | null>(null)
  const [report, setReport] = useState<OptimizeReport | null>(null)
  const [error, setError] = useState('')

  async function handleRun() {
    if (!window.confirm('Re-encode the media already uploaded? Replaced files are deleted from storage and cannot be recovered.')) return

    setRunning(true)
    setError('')
    setReport(null)
    setProgress(null)
    try {
      setReport(await optimizeExistingMedia(setProgress))
    } catch {
      setError('The pass stopped early. Anything already rewritten is saved; run it again to pick up the rest.')
    } finally {
      setRunning(false)
      setProgress(null)
    }
  }

  const saved = report ? report.bytesBefore - report.bytesAfter : 0

  return <div className="admin-panel-stack">
    <header className="admin-panel-heading"><span className="admin-kicker">05 / MEDIA</span><h2>Slim down what is already up.</h2><p>New uploads are re-encoded for the web automatically. This pass does the same to event media uploaded before that existed. It covers events only — the hero background is left untouched.</p></header>

    <div className="admin-card">
      <p>Each event image is re-encoded at up to 1920px, and every gallery item gets the small thumbnail the strip uses. Videos keep their original file — only their cover artwork is generated. A file is replaced only when the new version is actually smaller, so running this twice changes nothing the second time.</p>
      <p className="admin-auth-note"><Gauge aria-hidden="true" /> Leave this tab open while it runs: the work happens in this browser.</p>
      <button className="admin-button admin-button-primary" type="button" onClick={() => void handleRun()} disabled={running}>
        <Wand2 aria-hidden="true" /> {running ? 'Optimizing…' : 'Optimize existing media'}
      </button>
    </div>

    {progress && <div className="admin-card" role="status" aria-live="polite">
      <p><strong>{progress.done} / {progress.total}</strong> · {progress.label}</p>
    </div>}

    {error && <div className="admin-card admin-error" role="alert">{error}</div>}

    {report && <div className="admin-card" role="status">
      <h3>Done.</h3>
      <ul>
        <li>{report.rewritten} file{report.rewritten === 1 ? '' : 's'} replaced with a lighter version</li>
        <li>{report.thumbnails} thumbnail{report.thumbnails === 1 ? '' : 's'} generated</li>
        <li>{report.skipped} left alone (already small enough, animated, or not stored here)</li>
        {report.failed > 0 && <li>{report.failed} could not be processed</li>}
      </ul>
      {report.rewritten > 0 && <p><strong>{formatMegabytes(saved)}</strong> less to download, down from {formatMegabytes(report.bytesBefore)}.</p>}
      {report.notes.length > 0 && <ul className="admin-auth-note">{report.notes.map((note) => <li key={note}>{note}</li>)}</ul>}
    </div>}
  </div>
}
