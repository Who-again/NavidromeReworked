import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  BarChart3,
  Clock,
  Disc3,
  Headphones,
  Layers,
  ListMusic,
  RefreshCw,
  Tags,
  User,
} from 'lucide-react';
import { apiRequest } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import { Artwork } from '@/components/shared/Artwork';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { GradientBackground } from '@/components/ui/gradient-background';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

type StatsApiRange = 'week' | 'month' | 'year' | 'all';

interface TopArtistItem {
  name: string;
  plays: number;
  durationSecs: number;
  coverArt?: string;
  artistId?: string;
}

interface TopAlbumItem {
  id: string;
  name: string;
  artist: string;
  plays: number;
  durationSecs: number;
  coverArt?: string;
}

interface TopGenreItem {
  name: string;
  plays: number;
}

interface DailyActivityPoint {
  date: string;
  plays: number;
}

interface CodecBreakdownItem {
  suffix: string;
  tracks: number;
  isLossless: boolean;
}

interface NormalizedStatsSummary {
  range: StatsApiRange;
  totalPlays: number;
  totalDurationSecs: number;
  uniqueTracks: number;
  topArtists: TopArtistItem[];
  topAlbums: TopAlbumItem[];
  topGenres: TopGenreItem[];
  dailyActivity: DailyActivityPoint[];
  codecBreakdown: CodecBreakdownItem[];
}

const RANGE_OPTIONS: ReadonlyArray<{ value: StatsApiRange; label: string }> = [
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
  { value: 'all', label: 'All Time' },
];

const HEATMAP_DAYS = 90;
const CELL_SIZE = 12;
const CELL_GAP = 3;
const CELL_STEP = CELL_SIZE + CELL_GAP;
const GRID_LEFT_OFFSET = 28;
const GRID_TOP_OFFSET = 18;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function normalizeStatsSummary(raw: unknown, fallbackRange: StatsApiRange): NormalizedStatsSummary {
  const obj = asRecord(raw) ?? {};
  const rawRange = asString(obj.range)?.toLowerCase();
  const range: StatsApiRange =
    rawRange === 'week' || rawRange === 'month' || rawRange === 'year' || rawRange === 'all'
      ? rawRange
      : fallbackRange;

  const rawArtists = Array.isArray(obj.topArtists) ? obj.topArtists : [];
  const topArtists: TopArtistItem[] = [];
  for (const entry of rawArtists) {
    const r = asRecord(entry);
    if (!r) continue;
    topArtists.push({
      name: asString(r.name) ?? 'Unknown Artist',
      plays: asNumber(r.plays ?? r.playCount),
      durationSecs: asNumber(r.durationSecs ?? r.durationSeconds),
      coverArt: asString(r.coverArt),
      artistId: asString(r.artistId ?? r.id),
    });
  }

  const rawAlbums = Array.isArray(obj.topAlbums) ? obj.topAlbums : [];
  const topAlbums: TopAlbumItem[] = [];
  for (const entry of rawAlbums) {
    const r = asRecord(entry);
    if (!r) continue;
    topAlbums.push({
      id: asString(r.id) ?? '',
      name: asString(r.name) ?? 'Unknown Album',
      artist: asString(r.artist) ?? 'Unknown Artist',
      plays: asNumber(r.plays ?? r.playCount),
      durationSecs: asNumber(r.durationSecs ?? r.durationSeconds),
      coverArt: asString(r.coverArt),
    });
  }

  const rawGenres = Array.isArray(obj.topGenres) ? obj.topGenres : [];
  const topGenres: TopGenreItem[] = [];
  for (const entry of rawGenres) {
    const r = asRecord(entry);
    if (!r) continue;
    const name = asString(r.name ?? r.genre);
    if (!name) continue;
    topGenres.push({
      name,
      plays: asNumber(r.plays ?? r.playCount),
    });
  }

  const rawDaily = Array.isArray(obj.dailyActivity)
    ? obj.dailyActivity
    : Array.isArray(obj.activityByDay)
      ? obj.activityByDay
      : [];
  const dailyActivity: DailyActivityPoint[] = [];
  for (const entry of rawDaily) {
    const r = asRecord(entry);
    if (!r) continue;
    const date = asString(r.date);
    if (!date) continue;
    dailyActivity.push({
      date,
      plays: asNumber(r.plays ?? r.playCount),
    });
  }

  const rawCodecs = Array.isArray(obj.codecBreakdown) ? obj.codecBreakdown : [];
  const codecBreakdown: CodecBreakdownItem[] = [];
  for (const entry of rawCodecs) {
    const r = asRecord(entry);
    if (!r) continue;
    codecBreakdown.push({
      suffix: asString(r.suffix)?.toLowerCase() ?? 'unknown',
      tracks: asNumber(r.tracks),
      isLossless: Boolean(r.isLossless),
    });
  }

  return {
    range,
    totalPlays: asNumber(obj.totalPlays),
    totalDurationSecs: asNumber(obj.totalDurationSecs ?? obj.totalDurationSeconds),
    uniqueTracks: asNumber(obj.uniqueTracks ?? obj.uniqueSongs),
    topArtists,
    topAlbums,
    topGenres,
    dailyActivity,
    codecBreakdown,
  };
}

function formatListeningTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  if (safe === 0) return '0m';
  const days = Math.floor(safe / 86400);
  const hours = Math.floor((safe % 86400) / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${safe}s`;
}

function formatCount(value: number): string {
  return value.toLocaleString();
}

function parseIsoDayUtc(isoDate: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10) - 1;
  const day = Number.parseInt(match[3], 10);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  return new Date(Date.UTC(year, month, day));
}

function formatIsoDayUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildHeatmapDays(points: DailyActivityPoint[]): Array<{ date: string; plays: number; utc: Date }> {
  const lookup = new Map<string, number>();
  for (const p of points) {
    const dayKey = p.date.slice(0, 10);
    lookup.set(dayKey, (lookup.get(dayKey) ?? 0) + p.plays);
  }

  let endDate = new Date();
  endDate = new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate()));
  if (points.length > 0) {
    const lastParsed = parseIsoDayUtc(points[points.length - 1].date);
    if (lastParsed) endDate = lastParsed;
  }

  const out: Array<{ date: string; plays: number; utc: Date }> = [];
  for (let i = HEATMAP_DAYS - 1; i >= 0; i--) {
    const utc = new Date(endDate.getTime() - i * 86_400_000);
    const key = formatIsoDayUtc(utc);
    out.push({ date: key, plays: lookup.get(key) ?? 0, utc });
  }
  return out;
}

function heatmapFillClass(plays: number, maxPlays: number): string {
  if (plays <= 0 || maxPlays <= 0) return 'fill-muted';
  const ratio = plays / maxPlays;
  if (ratio <= 0.25) return 'fill-brand/25';
  if (ratio <= 0.5) return 'fill-brand/50';
  if (ratio <= 0.75) return 'fill-brand/75';
  return 'fill-brand';
}

function ActivityHeatmap({ points }: { points: DailyActivityPoint[] }) {
  const { cells, weekCount, monthLabels, maxPlays, activeDays, totalWindowPlays } = useMemo(() => {
    const days = buildHeatmapDays(points);
    const firstWeekday = days[0]?.utc.getUTCDay() ?? 0;
    let peak = 0;
    let active = 0;
    let windowSum = 0;
    const labels: Array<{ label: string; col: number }> = [];
    let lastMonth = -1;

    const mapped = days.map((day, idx) => {
      const slot = firstWeekday + idx;
      const col = Math.floor(slot / 7);
      const row = slot % 7;
      if (day.plays > peak) peak = day.plays;
      if (day.plays > 0) active += 1;
      windowSum += day.plays;
      const month = day.utc.getUTCMonth();
      if (month !== lastMonth) {
        if (labels.length === 0 || col - labels[labels.length - 1].col >= 2) {
          labels.push({ label: MONTH_NAMES[month], col });
        }
        lastMonth = month;
      }
      return {
        date: day.date,
        plays: day.plays,
        x: GRID_LEFT_OFFSET + col * CELL_STEP,
        y: GRID_TOP_OFFSET + row * CELL_STEP,
      };
    });

    const totalSlots = firstWeekday + days.length;
    const cols = Math.max(1, Math.ceil(totalSlots / 7));
    return {
      cells: mapped,
      weekCount: cols,
      monthLabels: labels,
      maxPlays: peak,
      activeDays: active,
      totalWindowPlays: windowSum,
    };
  }, [points]);

  const svgWidth = GRID_LEFT_OFFSET + weekCount * CELL_STEP;
  const svgHeight = GRID_TOP_OFFSET + 7 * CELL_STEP;

  return (
    <Card className="border border-border bg-card/60 ring-0">
      <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <Activity className="size-4 text-brand" />
            90-Day Activity
          </CardTitle>
          <CardDescription className="text-xs">
            <span className="font-mono tabular-nums text-foreground">{formatCount(totalWindowPlays)}</span> plays across{' '}
            <span className="font-mono tabular-nums text-foreground">{activeDays}</span> active{' '}
            {activeDays === 1 ? 'day' : 'days'}
            {maxPlays > 0 && (
              <>
                {' '}
                · peak{' '}
                <span className="font-mono tabular-nums text-foreground">{formatCount(maxPlays)}</span>/day
              </>
            )}
          </CardDescription>
        </div>

        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span>Less</span>
          <span className="inline-block size-2.5 rounded-[2px] border border-border/60 bg-muted" />
          <span className="inline-block size-2.5 rounded-[2px] border border-border/60 bg-brand/25" />
          <span className="inline-block size-2.5 rounded-[2px] border border-border/60 bg-brand/50" />
          <span className="inline-block size-2.5 rounded-[2px] border border-border/60 bg-brand/75" />
          <span className="inline-block size-2.5 rounded-[2px] border border-border/60 bg-brand" />
          <span>More</span>
        </div>
      </CardHeader>

      <CardContent>
        <div className="overflow-x-auto pb-1">
          <svg
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            role="img"
            aria-label={`90-day listening activity heatmap showing ${totalWindowPlays} plays across ${activeDays} active days`}
            className="block h-auto w-full min-w-[320px] max-w-[680px]"
          >
            {monthLabels.map((item) => (
              <text
                key={`${item.label}-${item.col}`}
                x={GRID_LEFT_OFFSET + item.col * CELL_STEP}
                y={11}
                className="fill-muted-foreground text-[9px] font-medium"
              >
                {item.label}
              </text>
            ))}

            {[
              { label: 'Mon', row: 1 },
              { label: 'Wed', row: 3 },
              { label: 'Fri', row: 5 },
            ].map((day) => (
              <text
                key={day.label}
                x={0}
                y={GRID_TOP_OFFSET + day.row * CELL_STEP + 9}
                className="fill-muted-foreground text-[9px]"
              >
                {day.label}
              </text>
            ))}

            {cells.map((cell) => (
              <rect
                key={cell.date}
                x={cell.x}
                y={cell.y}
                width={CELL_SIZE}
                height={CELL_SIZE}
                rx={2.5}
                ry={2.5}
                strokeWidth={0.75}
                aria-label={`${cell.date}: ${cell.plays} ${cell.plays === 1 ? 'play' : 'plays'}`}
                className={cn(
                  'stroke-border/50 transition-opacity hover:opacity-80',
                  heatmapFillClass(cell.plays, maxPlays),
                )}
              >
                <title>
                  {cell.date}: {cell.plays} {cell.plays === 1 ? 'play' : 'plays'}
                </title>
              </rect>
            ))}
          </svg>
        </div>
      </CardContent>
    </Card>
  );
}

function CodecBreakdownCard({ entries }: { entries: CodecBreakdownItem[] }) {
  const { totalTracks, losslessTracks, lossyTracks, losslessPct, lossyPct, maxTracks } = useMemo(() => {
    let total = 0;
    let lossless = 0;
    let peak = 0;
    for (const item of entries) {
      total += item.tracks;
      if (item.isLossless) lossless += item.tracks;
      if (item.tracks > peak) peak = item.tracks;
    }
    const lossy = Math.max(0, total - lossless);
    const lPct = total > 0 ? Math.round((lossless / total) * 1000) / 10 : 0;
    const lyPct = total > 0 ? Math.round((100 - lPct) * 10) / 10 : 0;
    return {
      totalTracks: total,
      losslessTracks: lossless,
      lossyTracks: lossy,
      losslessPct: lPct,
      lossyPct: lyPct,
      maxTracks: peak,
    };
  }, [entries]);

  return (
    <Card className="border border-border bg-card/60 ring-0">
      <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <Layers className="size-4 text-brand" />
            Audio Format &amp; Lossless Breakdown
          </CardTitle>
          <CardDescription className="text-xs">
            Distribution across{' '}
            <span className="font-mono tabular-nums text-foreground">{formatCount(totalTracks)}</span> indexed library{' '}
            {totalTracks === 1 ? 'track' : 'tracks'}
          </CardDescription>
        </div>

        {totalTracks > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="success" className="font-mono tabular-nums">
              {losslessPct.toFixed(1)}% Lossless
            </Badge>
            <Badge variant="outline" className="font-mono tabular-nums text-muted-foreground">
              {lossyPct.toFixed(1)}% Lossy
            </Badge>
          </div>
        )}
      </CardHeader>

      <CardContent className="space-y-5">
        {totalTracks === 0 ? (
          <p className="text-xs text-muted-foreground">
            Codec breakdown appears once audio tracks are scanned into the library.
          </p>
        ) : (
          <>
            <div className="space-y-2">
              <div className="flex h-3 w-full overflow-hidden rounded-full border border-border/60 bg-muted">
                {losslessPct > 0 && (
                  <div
                    className="h-full bg-brand transition-all duration-300"
                    style={{ width: `${losslessPct}%` }}
                    title={`Lossless: ${formatCount(losslessTracks)} tracks (${losslessPct.toFixed(1)}%)`}
                  />
                )}
                {lossyPct > 0 && (
                  <div
                    className="h-full bg-muted-foreground/45 transition-all duration-300"
                    style={{ width: `${lossyPct}%` }}
                    title={`Lossy: ${formatCount(lossyTracks)} tracks (${lossyPct.toFixed(1)}%)`}
                  />
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2 rounded-full bg-brand" />
                  Lossless ·{' '}
                  <span className="font-mono tabular-nums text-foreground">{formatCount(losslessTracks)}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2 rounded-full bg-muted-foreground/50" />
                  Lossy ·{' '}
                  <span className="font-mono tabular-nums text-foreground">{formatCount(lossyTracks)}</span>
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {entries.map((codec) => {
                const sharePct = totalTracks > 0 ? (codec.tracks / totalTracks) * 100 : 0;
                const barWidth = maxTracks > 0 ? (codec.tracks / maxTracks) * 100 : 0;
                return (
                  <div key={codec.suffix} className="space-y-1.5 rounded-lg border border-border/70 bg-background/50 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold uppercase tracking-wide text-foreground">
                          {codec.suffix}
                        </span>
                        <Badge
                          variant={codec.isLossless ? 'success' : 'secondary'}
                          className="h-4 px-1.5 text-[10px]"
                        >
                          {codec.isLossless ? 'Lossless' : 'Lossy'}
                        </Badge>
                      </div>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {formatCount(codec.tracks)} ({sharePct.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all duration-300',
                          codec.isLossless ? 'bg-brand' : 'bg-muted-foreground/55',
                        )}
                        style={{ width: `${Math.max(2, barWidth)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function StatsSkeleton() {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-24 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-52 w-full rounded-xl" />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-72 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-44 w-full rounded-xl" />
    </div>
  );
}

function KpiCard({
  label,
  value,
  sublabel,
  icon,
  accent = false,
}: {
  label: string;
  value: string;
  sublabel: string;
  icon: React.ReactNode;
  accent?: boolean;
}) {
  return (
    <Card className="border border-border bg-card/60 ring-0" size="sm">
      <CardContent className="flex flex-col gap-2 py-1">
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="truncate font-medium">{label}</span>
          <span className={cn('shrink-0', accent ? 'text-brand' : 'text-muted-foreground')}>{icon}</span>
        </div>
        <div
          title={value}
          className="truncate font-mono text-2xl font-semibold tracking-tight tabular-nums text-foreground"
        >
          {value}
        </div>
        <p className="truncate text-[11px] text-muted-foreground">{sublabel}</p>
      </CardContent>
    </Card>
  );
}

export function StatsView() {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  const [range, setRange] = useState<StatsApiRange>('month');

  const query = useQuery<NormalizedStatsSummary>({
    queryKey: ['api', sessionId, 'stats', 'summary', range],
    enabled: Boolean(sessionId),
    staleTime: 60_000,
    queryFn: async () => {
      const raw = await apiRequest<unknown>(`/api/stats/summary?range=${encodeURIComponent(range)}`);
      return normalizeStatsSummary(raw, range);
    },
  });

  const stats = query.data;
  const topArtistMax = stats?.topArtists[0]?.plays ?? 1;
  const topAlbumMax = stats?.topAlbums[0]?.plays ?? 1;
  const topGenreMax = stats?.topGenres[0]?.plays ?? 1;
  const topGenreName = stats?.topGenres[0]?.name ?? '—';
  const rangeLabel = RANGE_OPTIONS.find((opt) => opt.value === range)?.label ?? 'Month';

  return (
    <div className="space-y-6">
      <GradientBackground className="rounded-xl border border-border">
        <div className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-brand">
              Listening Wrapped
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">Listening Stats</h1>
            <p className="text-xs text-muted-foreground">
              Your play history, top rotations, 90-day listening cadence, and library codec profile.
            </p>
          </div>

          <Tabs value={range} onValueChange={(next) => setRange(next as StatsApiRange)}>
            <TabsList>
              {RANGE_OPTIONS.map((opt) => (
                <TabsTrigger key={opt.value} value={opt.value} className="px-3 text-xs">
                  {opt.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      </GradientBackground>

      {query.isLoading ? (
        <StatsSkeleton />
      ) : query.isError ? (
        <Empty className="border border-dashed border-border py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <AlertCircle />
            </EmptyMedia>
            <EmptyTitle>Could not load listening stats</EmptyTitle>
            <EmptyDescription>
              {query.error instanceof Error
                ? query.error.message
                : 'The server failed to return listening summary metrics.'}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
              <RefreshCw className="size-3.5" />
              Retry
            </Button>
          </EmptyContent>
        </Empty>
      ) : !stats || (stats.totalPlays === 0 && stats.codecBreakdown.length === 0) ? (
        <Empty className="border border-dashed border-border py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BarChart3 />
            </EmptyMedia>
            <EmptyTitle>No listening data yet</EmptyTitle>
            <EmptyDescription>
              Play tracks across your library to build your Wrapped summary, top artists, and activity heatmap.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {range !== 'all' && (
                <Button size="sm" variant="outline" onClick={() => setRange('all')}>
                  View All Time
                </Button>
              )}
              <Button size="sm" className="bg-brand text-brand-foreground hover:bg-brand/90" asChild>
                <Link to="/albums">Browse Albums</Link>
              </Button>
            </div>
          </EmptyContent>
        </Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiCard
              label="Total Plays"
              value={formatCount(stats.totalPlays)}
              sublabel={`${rangeLabel} window`}
              icon={<Headphones className="size-4" />}
              accent
            />
            <KpiCard
              label="Listening Time"
              value={formatListeningTime(stats.totalDurationSecs)}
              sublabel="Cumulative playback"
              icon={<Clock className="size-4" />}
            />
            <KpiCard
              label="Unique Tracks"
              value={formatCount(stats.uniqueTracks)}
              sublabel="Distinct songs played"
              icon={<ListMusic className="size-4" />}
            />
            <KpiCard
              label="Top Genre"
              value={topGenreName}
              sublabel={
                stats.topGenres[0]
                  ? `${formatCount(stats.topGenres[0].plays)} ${stats.topGenres[0].plays === 1 ? 'play' : 'plays'}`
                  : 'No genre tags yet'
              }
              icon={<Tags className="size-4" />}
            />
          </div>

          <ActivityHeatmap points={stats.dailyActivity} />

          {stats.totalPlays === 0 ? (
            <Empty className="border border-dashed border-border py-10">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <BarChart3 />
                </EmptyMedia>
                <EmptyTitle>No plays recorded in {rangeLabel.toLowerCase()}</EmptyTitle>
                <EmptyDescription>
                  Try expanding the timeframe to see your top artists, albums, and genres.
                </EmptyDescription>
              </EmptyHeader>
              {range !== 'all' && (
                <EmptyContent>
                  <Button size="sm" variant="outline" onClick={() => setRange('all')}>
                    Switch to All Time
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {/* Top Artists */}
              <Card className="border border-border bg-card/60 ring-0">
                <CardHeader className="flex flex-row items-center justify-between gap-2">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                      <User className="size-4 text-muted-foreground" />
                      Top Artists
                    </CardTitle>
                    <CardDescription className="text-xs">Most played in {rangeLabel.toLowerCase()}</CardDescription>
                  </div>
                  <Link
                    to="/artists"
                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                  >
                    All <ArrowUpRight className="size-3" />
                  </Link>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  {stats.topArtists.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No artist plays yet.</p>
                  ) : (
                    stats.topArtists.map((artist, idx) => {
                      const pct = Math.max(4, Math.round((artist.plays / Math.max(1, topArtistMax)) * 100));
                      const rowContent = (
                        <div className="group flex items-center gap-3 rounded-lg border border-transparent p-1.5 transition-colors hover:border-border hover:bg-accent/50">
                          <span
                            className={cn(
                              'w-5 shrink-0 font-mono text-[11px] font-semibold tabular-nums',
                              idx === 0 ? 'text-brand' : 'text-muted-foreground',
                            )}
                          >
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <Artwork
                            coverArtId={artist.coverArt}
                            alt={artist.name}
                            size={120}
                            className="size-9 shrink-0 rounded-full"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-xs font-medium text-foreground">{artist.name}</span>
                              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                                {formatCount(artist.plays)}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                                <div
                                  className={cn('h-full rounded-full', idx === 0 ? 'bg-brand' : 'bg-primary/50')}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                                {formatListeningTime(artist.durationSecs)}
                              </span>
                            </div>
                          </div>
                        </div>
                      );

                      return artist.artistId ? (
                        <Link
                          key={`${artist.artistId}-${idx}`}
                          to="/artists/$artistId"
                          params={{ artistId: artist.artistId }}
                          className="block"
                        >
                          {rowContent}
                        </Link>
                      ) : (
                        <Link key={`${artist.name}-${idx}`} to="/artists" className="block">
                          {rowContent}
                        </Link>
                      );
                    })
                  )}
                </CardContent>
              </Card>

              {/* Top Albums */}
              <Card className="border border-border bg-card/60 ring-0">
                <CardHeader className="flex flex-row items-center justify-between gap-2">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                      <Disc3 className="size-4 text-muted-foreground" />
                      Top Albums
                    </CardTitle>
                    <CardDescription className="text-xs">Heavy rotation releases</CardDescription>
                  </div>
                  <Link
                    to="/albums"
                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                  >
                    All <ArrowUpRight className="size-3" />
                  </Link>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  {stats.topAlbums.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No album plays yet.</p>
                  ) : (
                    stats.topAlbums.map((album, idx) => {
                      const pct = Math.max(4, Math.round((album.plays / Math.max(1, topAlbumMax)) * 100));
                      const hasRealAlbumId = Boolean(album.id) && !album.id.includes('::');
                      const rowContent = (
                        <div className="group flex items-center gap-3 rounded-lg border border-transparent p-1.5 transition-colors hover:border-border hover:bg-accent/50">
                          <span
                            className={cn(
                              'w-5 shrink-0 font-mono text-[11px] font-semibold tabular-nums',
                              idx === 0 ? 'text-brand' : 'text-muted-foreground',
                            )}
                          >
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <Artwork
                            coverArtId={album.coverArt ?? (hasRealAlbumId ? album.id : undefined)}
                            alt={album.name}
                            size={120}
                            className="size-9 shrink-0 rounded-md"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-xs font-medium text-foreground">{album.name}</span>
                              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                                {formatCount(album.plays)}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="truncate text-[11px] text-muted-foreground">{album.artist}</span>
                              <div className="h-1 w-14 shrink-0 overflow-hidden rounded-full bg-muted sm:w-16">
                                <div
                                  className={cn('h-full rounded-full', idx === 0 ? 'bg-brand' : 'bg-primary/50')}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          </div>
                        </div>
                      );

                      return hasRealAlbumId ? (
                        <Link
                          key={`${album.id}-${idx}`}
                          to="/albums/$albumId"
                          params={{ albumId: album.id }}
                          className="block"
                        >
                          {rowContent}
                        </Link>
                      ) : (
                        <Link key={`${album.name}-${idx}`} to="/albums" className="block">
                          {rowContent}
                        </Link>
                      );
                    })
                  )}
                </CardContent>
              </Card>

              {/* Top Genres */}
              <Card className="border border-border bg-card/60 ring-0">
                <CardHeader className="flex flex-row items-center justify-between gap-2">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                      <Tags className="size-4 text-muted-foreground" />
                      Top Genres
                    </CardTitle>
                    <CardDescription className="text-xs">Filter songs by mood or style</CardDescription>
                  </div>
                  <Link
                    to="/genres"
                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                  >
                    All <ArrowUpRight className="size-3" />
                  </Link>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  {stats.topGenres.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No genre plays recorded yet.</p>
                  ) : (
                    stats.topGenres.map((genre, idx) => {
                      const pct = Math.max(4, Math.round((genre.plays / Math.max(1, topGenreMax)) * 100));
                      return (
                        <Link
                          key={`${genre.name}-${idx}`}
                          to="/songs"
                          search={{ genre: genre.name }}
                          className="group block rounded-lg border border-transparent p-2 transition-colors hover:border-border hover:bg-accent/50"
                        >
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span
                                className={cn(
                                  'w-5 shrink-0 font-mono text-[11px] font-semibold tabular-nums',
                                  idx === 0 ? 'text-brand' : 'text-muted-foreground',
                                )}
                              >
                                {String(idx + 1).padStart(2, '0')}
                              </span>
                              <span className="truncate text-xs font-medium text-foreground">{genre.name}</span>
                            </div>
                            <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                              {formatCount(genre.plays)}
                            </span>
                          </div>
                          <div className="ml-7 h-1.5 overflow-hidden rounded-full bg-muted">
                            <div
                              className={cn(
                                'h-full rounded-full transition-all duration-300',
                                idx === 0 ? 'bg-brand' : 'bg-primary/50',
                              )}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </Link>
                      );
                    })
                  )}
                </CardContent>
              </Card>
            </div>
          )}

          <CodecBreakdownCard entries={stats.codecBreakdown} />
        </>
      )}
    </div>
  );
}
