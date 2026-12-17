import type { MediaItem } from "@scroblarr/shared";
import { LRUCache } from "lru-cache";

const MAX_ENTRIES = 500;

type CachedSeriesIds = {
  tmdbSeriesId: number;
  tvdbSeriesId?: number;
  imdbSeriesId?: string;
  seasonNumber?: number;
  dropTvdbSeriesId?: boolean;
};

/**
 * Process-lifetime in-memory cache shared by every MediaIdEnricher instance
 * (SyncService, PosterService, retries). Bounded LRU; not persisted.
 */
const byTvdbEpisodeId = new LRUCache<number, CachedSeriesIds>({
  max: MAX_ENTRIES,
});
const byShowTitleYearSeason = new LRUCache<string, CachedSeriesIds>({
  max: MAX_ENTRIES,
});

function showKey(title: string, year: number, seasonNumber: number): string {
  return `${title.toLowerCase()}::${year}::${seasonNumber}`;
}

function seriesIdsConflict(media: MediaItem, cached: CachedSeriesIds): boolean {
  if (
    media.tvdbSeriesId != null &&
    cached.tvdbSeriesId != null &&
    media.tvdbSeriesId !== cached.tvdbSeriesId
  ) {
    return true;
  }
  if (
    media.imdbSeriesId != null &&
    cached.imdbSeriesId != null &&
    media.imdbSeriesId !== cached.imdbSeriesId
  ) {
    return true;
  }
  return false;
}

export function clearMediaIdEnrichmentCache(): void {
  byTvdbEpisodeId.clear();
  byShowTitleYearSeason.clear();
}

/**
 * Seed missing series IDs from prior enrichments in this process.
 * Episode TVDB → series helps retries; title+year+season → series helps binge scrobbles.
 * Title cache requires a finite year so unknown-year titles cannot collide.
 */
export function applyCachedMediaIds(media: MediaItem): MediaItem {
  if (media.type !== "episode" || media.tmdbSeriesId != null) {
    return media;
  }

  let cached: CachedSeriesIds | undefined;
  let fromEpisodeKey = false;
  if (media.tvdbEpisodeId != null) {
    cached = byTvdbEpisodeId.get(media.tvdbEpisodeId);
    fromEpisodeKey = cached != null;
  }
  if (
    !cached &&
    media.title &&
    Number.isFinite(media.year) &&
    media.seasonNumber !== undefined
  ) {
    cached = byShowTitleYearSeason.get(
      showKey(media.title, media.year!, media.seasonNumber)
    );
    fromEpisodeKey = false;
  }
  if (!cached || seriesIdsConflict(media, cached)) {
    return media;
  }

  return {
    ...media,
    tmdbSeriesId: cached.tmdbSeriesId,
    tvdbSeriesId: cached.dropTvdbSeriesId
      ? cached.tvdbSeriesId
      : (media.tvdbSeriesId ?? cached.tvdbSeriesId),
    imdbSeriesId: media.imdbSeriesId ?? cached.imdbSeriesId,
    ...(fromEpisodeKey && cached.seasonNumber != null
      ? { seasonNumber: cached.seasonNumber }
      : {}),
  };
}

/**
 * Remember enrichment results. Pass `original` (pre-enrichment media) so sequel
 * and season-remap results are not reused under a parent title+year key.
 * Use `episodeKeyOnly` for sequel remaps that keep the parent title/season.
 */
export function rememberEnrichedMediaIds(
  media: MediaItem,
  original?: MediaItem,
  options?: { episodeKeyOnly?: boolean }
): void {
  if (media.type !== "episode" || media.tmdbSeriesId == null) {
    return;
  }

  const seasonRemapped =
    original?.type === "episode" &&
    original.seasonNumber !== undefined &&
    media.seasonNumber !== undefined &&
    original.seasonNumber !== media.seasonNumber;

  const seriesIdentityChanged =
    original?.type === "episode" &&
    ((original.tvdbSeriesId != null &&
      media.tvdbSeriesId !== original.tvdbSeriesId) ||
      (original.imdbSeriesId != null &&
        media.imdbSeriesId != null &&
        media.imdbSeriesId !== original.imdbSeriesId));

  const dropTvdbSeriesId =
    original?.type === "episode" &&
    original.tvdbSeriesId != null &&
    media.tvdbSeriesId == null;

  const entry: CachedSeriesIds = {
    tmdbSeriesId: media.tmdbSeriesId,
    tvdbSeriesId: media.tvdbSeriesId,
    imdbSeriesId: media.imdbSeriesId,
    ...(seasonRemapped ? { seasonNumber: media.seasonNumber } : {}),
    ...(dropTvdbSeriesId ? { dropTvdbSeriesId: true } : {}),
  };

  if (media.tvdbEpisodeId != null) {
    byTvdbEpisodeId.set(media.tvdbEpisodeId, entry);
  }

  if (
    media.title &&
    Number.isFinite(media.year) &&
    media.seasonNumber !== undefined &&
    !seasonRemapped &&
    !seriesIdentityChanged &&
    !options?.episodeKeyOnly
  ) {
    byShowTitleYearSeason.set(
      showKey(media.title, media.year!, media.seasonNumber),
      {
        tmdbSeriesId: entry.tmdbSeriesId,
        tvdbSeriesId: entry.tvdbSeriesId,
        imdbSeriesId: entry.imdbSeriesId,
      }
    );
  }
}
