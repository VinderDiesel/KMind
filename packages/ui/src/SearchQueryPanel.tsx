import { useEffect, useMemo, useState } from 'react';
import {
  fetchSearchQueries,
  fetchSearchQuery,
  type SearchQueryLogEntry,
  type SearchQueryLogHit,
} from './api';

const MATCH_LABEL: Record<string, string> = {
  fulltext: '全文',
  semantic: '向量',
  graph: '图谱',
  entity: '实体',
  anchor: '代码锚点',
  id: '精确 id',
  structured: '结构化',
};

const ROLE_LABEL: Record<string, string> = {
  focus: '焦点',
  alternative: '备选',
  related: '关联',
  facet: '分面',
  result: '结果',
};

interface SearchQueryPanelProps {
  onOpenAsset: (id: string) => void;
}

/**
 * Read-only observability: list every search/pack call and drill into
 * match channels plus pack assembly.
 */
export function SearchQueryPanel({ onOpenAsset }: SearchQueryPanelProps) {
  const [kind, setKind] = useState<'all' | 'search' | 'pack'>('all');
  const [hours, setHours] = useState(168);
  const [rows, setRows] = useState<SearchQueryLogEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SearchQueryLogEntry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    setLoading(true);
    setError(null);
    void fetchSearchQueries({
      hours,
      limit: 200,
      ...(kind === 'all' ? {} : { kind }),
    })
      .then((res) => {
        setRows(res.queries);
        if (selectedId && !res.queries.some((q) => q.id === selectedId)) {
          setSelectedId(res.queries[0]?.id ?? null);
        } else if (!selectedId && res.queries[0]?.id) {
          setSelectedId(res.queries[0].id);
        }
      })
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setLoading(false));
  }, [hours, kind, reloadKey]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void fetchSearchQuery(selectedId)
      .then(setDetail)
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message : String(e)),
      );
  }, [selectedId]);

  const hits = useMemo(
    () => detail?.hits ?? detail?.topHits ?? [],
    [detail],
  );

  return (
    <section className="query-panel" aria-label="检索观测">
      <div className="stats-toolbar">
        <h2>检索记录</h2>
        <div className="scope-toggle" role="group" aria-label="记录类型">
          {(
            [
              ['all', '全部'],
              ['search', 'search'],
              ['pack', 'pack'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={kind === id ? 'active' : ''}
              onClick={() => setKind(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="scope-toggle" role="group" aria-label="时间窗">
          {(
            [
              [24, '24h'],
              [168, '7天'],
              [720, '30天'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={hours === value ? 'active' : ''}
              onClick={() => setHours(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => setReloadKey((n) => n + 1)}>
          刷新
        </button>
      </div>

      {error && <p className="bad">加载失败：{error}</p>}
      {loading ? (
        <p className="warn">加载中…</p>
      ) : (
        <div className="query-layout">
          <div className="panel query-list">
            <h3>每一次检索</h3>
            {rows.length === 0 ? (
              <p className="muted">窗口内没有 search / pack 日志</p>
            ) : (
              <ul>
                {rows.map((row) => (
                  <li key={row.id ?? `${row.timestamp}-${row.query}`}>
                    <button
                      type="button"
                      className={row.id === selectedId ? 'active' : ''}
                      onClick={() => setSelectedId(row.id ?? null)}
                    >
                      <strong>{row.query || '（空查询）'}</strong>
                      <em>
                        {row.kind} · {row.source ?? 'unknown'} ·{' '}
                        {row.empty ? '空手' : `${row.resultCount} 条`} ·{' '}
                        {row.latencyMs}ms
                      </em>
                      <span>{formatTime(row.timestamp)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="panel query-detail">
            {!detail ? (
              <p className="muted">选择一条记录查看命中与整理过程</p>
            ) : (
              <>
                <h3>明细</h3>
                <div className="kv">
                  <span>query</span>
                  <b>{detail.query || '—'}</b>
                </div>
                <div className="kv">
                  <span>kind / source</span>
                  <b>
                    {detail.kind} / {detail.source ?? 'unknown'}
                    {detail.cacheHit ? ' · cache' : ''}
                  </b>
                </div>
                <div className="kv">
                  <span>结果</span>
                  <b>
                    {detail.empty ? '空手' : `${detail.resultCount} 条`} ·{' '}
                    {detail.latencyMs}ms
                  </b>
                </div>
                {detail.scope && (
                  <div className="kv">
                    <span>scope</span>
                    <b>{detail.scope}</b>
                  </div>
                )}
                {detail.project && (
                  <div className="kv">
                    <span>project</span>
                    <b>{detail.project}</b>
                  </div>
                )}
                {detail.type && (
                  <div className="kv">
                    <span>type</span>
                    <b>{detail.type}</b>
                  </div>
                )}
                {detail.limit != null && (
                  <div className="kv">
                    <span>limit</span>
                    <b>{detail.limit}</b>
                  </div>
                )}
                {detail.personalHitCount != null && (
                  <div className="kv">
                    <span>个人库命中</span>
                    <b>{detail.personalHitCount}</b>
                  </div>
                )}
                {(detail.vaults?.length ?? 0) > 0 && (
                  <div className="kv">
                    <span>vaults</span>
                    <b>{detail.vaults!.join(' · ')}</b>
                  </div>
                )}

                <h3 className="subhead">如何命中</h3>
                {detail.channels && Object.keys(detail.channels).length > 0 ? (
                  Object.entries(detail.channels).map(([ch, n]) => (
                    <div className="kv" key={ch}>
                      <span>{MATCH_LABEL[ch] ?? ch}</span>
                      <b>{n} 候选</b>
                    </div>
                  ))
                ) : (
                  <p className="muted">
                    旧日志未记录通道候选数；下方命中仍保留 matchedBy。
                  </p>
                )}
                {detail.channelsByVault &&
                  Object.entries(detail.channelsByVault).map(([vault, counts]) => (
                    <div className="kv" key={vault}>
                      <span>{vault} 通道</span>
                      <b>
                        {Object.entries(counts)
                          .map(
                            ([ch, n]) =>
                              `${MATCH_LABEL[ch] ?? ch} ${n}`,
                          )
                          .join(' · ')}
                      </b>
                    </div>
                  ))}
                <HitTable hits={hits} onOpenAsset={onOpenAsset} />

                {detail.kind === 'pack' && (
                  <>
                    <h3 className="subhead">如何整理返回</h3>
                    <AssemblyBlock entry={detail} onOpenAsset={onOpenAsset} />
                  </>
                )}

                {(detail.hints?.length ?? 0) > 0 && (
                  <>
                    <h3 className="subhead">hints</h3>
                    <ul className="action-list">
                      {detail.hints!.map((h) => (
                        <li key={h}>{h}</li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function HitTable({
  hits,
  onOpenAsset,
}: {
  hits: SearchQueryLogHit[];
  onOpenAsset: (id: string) => void;
}) {
  if (hits.length === 0) return <p className="muted">无命中</p>;
  return (
    <ul className="query-hits">
      {hits.map((hit, i) => (
        <li key={`${hit.id}-${i}`}>
          <button type="button" onClick={() => onOpenAsset(hit.id)}>
            <strong>
              {i + 1}. {hit.title ?? hit.id}
            </strong>
            <em>
              {hit.role ? `${ROLE_LABEL[hit.role] ?? hit.role} · ` : ''}
              {hit.role === 'related'
                ? '图谱关联'
                : `score ${hit.score.toFixed(3)}`}
              {hit.vault ? ` · ${hit.vault}` : ''}
            </em>
            <span>
              {(hit.matchedBy ?? [])
                .map((m) => MATCH_LABEL[m] ?? m)
                .join(' + ') ||
                (hit.role === 'related' ? '来自 focus.related' : '未记录通道')}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function AssemblyBlock({
  entry,
  onOpenAsset,
}: {
  entry: SearchQueryLogEntry;
  onOpenAsset: (id: string) => void;
}) {
  const assembly = entry.assembly;
  if (!assembly) {
    return (
      <p className="muted">
        旧 pack 日志只保留焦点与前几条备选。焦点 {entry.focusId ?? '无'}。
      </p>
    );
  }
  return (
    <>
      <div className="kv">
        <span>选焦点</span>
        <b>
          {assembly.mode === 'id'
            ? '按 id 打开'
            : assembly.mode === 'query'
              ? '检索第一名作为焦点'
              : '未命中'}
        </b>
      </div>
      {assembly.detail && (
        <div className="kv">
          <span>披露档</span>
          <b>{assembly.detail}</b>
        </div>
      )}
      {assembly.intent && (
        <div className="kv">
          <span>场景路由</span>
          <b>{assembly.intent}</b>
        </div>
      )}
      {assembly.focusId && (
        <div className="kv">
          <span>focus</span>
          <b>
            <button
              type="button"
              className="linkish"
              onClick={() => onOpenAsset(assembly.focusId!)}
            >
              {assembly.focusId}
            </button>
          </b>
        </div>
      )}
      {(assembly.focusMatchedBy?.length ?? 0) > 0 && (
        <div className="kv">
          <span>焦点通道</span>
          <b>
            {assembly.focusMatchedBy!
              .map((m) => MATCH_LABEL[m] ?? m)
              .join(' + ')}
          </b>
        </div>
      )}
      <div className="kv">
        <span>备选 / 关联 / 邻域</span>
        <b>
          {assembly.alternativeIds?.length ?? 0} /{' '}
          {assembly.relatedIds?.length ?? 0} / {assembly.neighborhoodCount ?? 0}
        </b>
      </div>
      {(assembly.relatedIds?.length ?? 0) > 0 && (
        <div className="kv">
          <span>关联卡</span>
          <b>
            {assembly.relatedIds!.map((id) => (
              <button
                key={id}
                type="button"
                className="linkish"
                onClick={() => onOpenAsset(id)}
              >
                {id}
              </button>
            ))}
          </b>
        </div>
      )}
      {(assembly.facetTypes?.length ?? 0) > 0 && (
        <div className="kv">
          <span>facets</span>
          <b>{assembly.facetTypes!.join(', ')}</b>
        </div>
      )}
      {assembly.budget && (
        <div className="kv">
          <span>预算</span>
          <b>
            {assembly.budget.usedChars}/{assembly.budget.maxChars}
            {assembly.budget.truncated
              ? ` · 裁剪 ${assembly.budget.truncatedSections.join(',')}`
              : ' · 未裁剪'}
            {assembly.budget.stopReason
              ? ` · ${assembly.budget.stopReason}`
              : ''}
          </b>
        </div>
      )}
      {(assembly.nextQueries?.length ?? 0) > 0 && (
        <div className="kv">
          <span>nextQueries</span>
          <b>{assembly.nextQueries!.join(' · ')}</b>
        </div>
      )}
    </>
  );
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}
