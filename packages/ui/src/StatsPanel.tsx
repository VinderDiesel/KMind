import { useEffect, useState } from 'react';
import {
  fetchIngest,
  fetchPlugins,
  fetchStats,
  type EgoGraph,
  type IngestReport,
  type PluginsReport,
  type StatsReport,
} from './api';
import { GraphView } from './GraphView';

export type StatsScope = 'project' | 'personal' | 'fusion';

interface StatsPanelProps {
  graph: EgoGraph | null;
  scope: StatsScope;
  onScopeChange: (scope: StatsScope) => void;
  onOpenAsset: (id: string) => void;
}

function StatCell({ label, value, tone }: { label: string; value: string | number; tone?: 'ok' | 'bad' }) {
  return (
    <div>
      {label}
      <strong className={tone ?? ''}>{value}</strong>
    </div>
  );
}

function distTable(dist: Record<string, number>, cap: number): Array<[string, number]> {
  return Object.entries(dist)
    .sort(([, a], [, b]) => b - a)
    .slice(0, cap);
}

const CAUSE_LABELS: Record<string, string> = {
  missing_content: '内容缺失',
  wrong_mapping: '映射错误',
  retrieval: '检索未命中',
  not_applied: '读过未落地',
  schema: '结构问题',
};

/**
 * Statistics tab: vault totals/distribution, ingest pipeline status, and
 * platform health — read-only, one-shot per scope change.
 */
export function StatsPanel({
  graph,
  scope,
  onScopeChange,
  onOpenAsset,
}: StatsPanelProps) {
  const [stats, setStats] = useState<StatsReport | null>(null);
  const [ingest, setIngest] = useState<IngestReport | null>(null);
  const [plugins, setPlugins] = useState<PluginsReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setStats(null);
    setError(null);
    void fetchStats(scope)
      .then(setStats)
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message : String(e)),
      );
  }, [scope]);

  useEffect(() => {
    void fetchIngest()
      .then(setIngest)
      .catch(() => {
        /* non-fatal */
      });
    void fetchPlugins()
      .then(setPlugins)
      .catch(() => {
        /* non-fatal */
      });
  }, []);

  const recallEmptyRate = (() => {
    const q = stats?.recall?.totals?.queries ?? 0;
    const empty = stats?.recall?.totals?.empty ?? 0;
    if (q === 0) return null;
    return Math.round((empty / q) * 100);
  })();

  const recallAppliedRate = (() => {
    const rate = stats?.recall?.appliedRate;
    if (typeof rate !== 'number') return null;
    return Math.round(rate * 100);
  })();

  return (
    <section className="panel stats-panel" aria-label="统计与观测">
      <div className="stats-toolbar">
        <h2>观测</h2>
        <div className="scope-toggle" role="group" aria-label="库范围">
          {(
            [
              ['project', '项目'],
              ['personal', '个人'],
              ['fusion', '融合'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={scope === id ? 'active' : ''}
              onClick={() => onScopeChange(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {stats && !stats.personalAvailable && scope !== 'project' && (
          <span className="warn">个人库不可用</span>
        )}
      </div>

      {error && <p className="bad">加载失败：{error}</p>}
      {!stats ? (
        <p className="warn">加载中…</p>
      ) : (
        <div className="stats-grid">
          <div className="stats-main">
            <div className="summary-grid">
              <StatCell label="assets" value={stats.totals.assets} />
              <StatCell label="近7天" value={stats.recent.d7} />
              <StatCell label="近30天" value={stats.recent.d30} />
              <StatCell
                label="alerts"
                value={stats.health.issueCount}
                tone={stats.health.issueCount === 0 ? 'ok' : 'bad'}
              />
              <StatCell
                label="recall空手"
                value={recallEmptyRate === null ? '—' : `${recallEmptyRate}%`}
              />
              <StatCell
                label="recall落地"
                value={
                  recallAppliedRate === null
                    ? '—'
                    : `${recallAppliedRate}% (${stats.recall.feedbackCount ?? 0})`
                }
              />
              <StatCell
                label="待审"
                value={
                  stats.pendingReview.ingestDigest +
                  stats.pendingReview.experienceCandidates
                }
              />
            </div>

            {stats.recall?.causeBreakdown &&
              Object.keys(stats.recall.causeBreakdown).length > 0 && (
                <div className="panel table-panel">
                  <h3>归因</h3>
                  {distTable(stats.recall.causeBreakdown, 8).map(
                    ([cause, n]) => (
                      <div className="kv" key={cause}>
                        <span title={cause}>
                          {CAUSE_LABELS[cause] ?? cause}
                        </span>
                        <b>{n}</b>
                      </div>
                    ),
                  )}
                </div>
              )}

            {graph ? (
              <div className="stats-graph">
                <div className="stats-subhead">知识地图</div>
                <GraphView graph={graph} mode="global" onSelect={onOpenAsset} />
              </div>
            ) : (
              <div className="stats-graph stats-graph-empty">
                <p className="muted">空库或图谱未加载 — 统计仍可用</p>
              </div>
            )}

            <div className="stats-tables">
              <div className="panel table-panel">
                <h3>type 分布</h3>
                {distTable(stats.byType, 8).length === 0 ? (
                  <p className="muted">空库</p>
                ) : (
                  distTable(stats.byType, 8).map(([t, n]) => (
                    <div className="kv" key={t}>
                      <span>{t}</span>
                      <b>{n}</b>
                    </div>
                  ))
                )}
              </div>
              <div className="panel table-panel">
                <h3>project 分布</h3>
                {distTable(stats.byProject, 8).length === 0 ? (
                  <p className="muted">空库</p>
                ) : (
                  distTable(stats.byProject, 8).map(([p, n]) => (
                    <div className="kv" key={p}>
                      <span>{p}</span>
                      <b>{n}</b>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="panel table-panel">
              <h3>待审草稿</h3>
              {stats.pendingReview.ingestDigest === 0 &&
              stats.pendingReview.experienceCandidates === 0 ? (
                <p className="muted">无待审项</p>
              ) : (
                <p className="health-status">
                  ingest 候选 {stats.pendingReview.ingestDigest} ·
                  经验候选 {stats.pendingReview.experienceCandidates}
                </p>
              )}
            </div>
          </div>

          <div className="stats-side">
            {ingest && (
              <div className="panel">
                <h2>ingest</h2>
                <div className="kv">
                  <span>policy</span>
                  <b>{ingest.policy}</b>
                </div>
                <div className="kv">
                  <span>enabled</span>
                  <b className={ingest.enabled ? 'ok' : ''}>
                    {ingest.enabled ? 'on' : 'off'}
                  </b>
                </div>
                <div className="kv">
                  <span>今日采集</span>
                  <b>{ingest.today.ingestedCount}</b>
                </div>
                <div className="kv">
                  <span>今日候选</span>
                  <b>{ingest.today.candidateCount}</b>
                </div>
                <div className="kv">
                  <span>lastRun</span>
                  <b>{ingest.lastRunAt ? ingest.lastRunAt.slice(0, 16).replace('T', ' ') : '—'}</b>
                </div>
                {ingest.runs && (
                  <div className="kv">
                    <span>tick</span>
                    <b className={ingest.runs.lastOk ? 'ok' : 'bad'}>
                      {ingest.runs.lastOk ? 'ok' : ingest.runs.lastError ?? 'err'}
                    </b>
                  </div>
                )}
                {ingest.degradedFromAuto && (
                  <p className="warn">autoReview 缺失，已降级 draft</p>
                )}
                {ingest.sources.map((s) => (
                  <div className="kv" key={s.glob}>
                    <span title={s.glob}>{s.platform}</span>
                    <b>{s.watermarks.length} 会话</b>
                  </div>
                ))}
              </div>
            )}

            {plugins && (
              <div className="panel">
                <h2>平台</h2>
                {plugins.platforms.map((p) => (
                  <div className="kv" key={p.id}>
                    <span title={p.label}>{p.id}</span>
                    <b className={p.doctor.ok ? '' : 'warn-val'}>
                      {p.kind}
                      {p.installed ? ' · 已装' : ''}
                      {p.doctor.ok ? '' : ' · 异常'}
                    </b>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}