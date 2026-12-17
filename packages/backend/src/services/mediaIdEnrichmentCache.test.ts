import type { MediaItem } from "@scroblarr/shared";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyCachedMediaIds,
  clearMediaIdEnrichmentCache,
  rememberEnrichedMediaIds,
} from "./mediaIdEnrichmentCache";

afterEach(() => {
  clearMediaIdEnrichmentCache();
});

function episode(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: "episode-1",
    type: "episode",
    title: "Run Away",
    year: 2026,
    seasonNumber: 1,
    episodeNumber: 1,
    ...overrides,
  };
}

describe("mediaIdEnrichmentCache", () => {
  it("seeds tmdbSeriesId from a prior TVDB episode enrichment", () => {
    rememberEnrichedMediaIds(
      episode({
        tvdbEpisodeId: 11412110,
        tmdbSeriesId: 244244,
      })
    );

    expect(
      applyCachedMediaIds(
        episode({
          tvdbEpisodeId: 11412110,
          episodeNumber: 6,
        })
      )
    ).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 244244,
        tvdbEpisodeId: 11412110,
      })
    );
  });

  it("seeds tmdbSeriesId for a different episode via title and year", () => {
    rememberEnrichedMediaIds(
      episode({
        tvdbEpisodeId: 11412110,
        tmdbSeriesId: 244244,
        episodeNumber: 6,
      })
    );

    expect(
      applyCachedMediaIds(
        episode({
          tvdbEpisodeId: 11412111,
          episodeNumber: 7,
        })
      )
    ).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 244244,
        tvdbEpisodeId: 11412111,
      })
    );
  });

  it("does not override an existing tmdbSeriesId", () => {
    rememberEnrichedMediaIds(
      episode({
        tvdbEpisodeId: 11412110,
        tmdbSeriesId: 244244,
      })
    );

    const media = episode({
      tvdbEpisodeId: 11412110,
      tmdbSeriesId: 1,
    });
    expect(applyCachedMediaIds(media)).toBe(media);
  });

  it("does not cache or apply title matches when year is unknown", () => {
    rememberEnrichedMediaIds(
      episode({
        title: "Orphan",
        year: undefined,
        tvdbEpisodeId: 1,
        tmdbSeriesId: 100,
      })
    );

    expect(
      applyCachedMediaIds(
        episode({
          title: "Orphan",
          year: undefined,
          tvdbEpisodeId: 2,
          episodeNumber: 2,
        })
      ).tmdbSeriesId
    ).toBeUndefined();
  });

  it("leaves media unchanged when supplied series IDs conflict with the cache", () => {
    rememberEnrichedMediaIds(
      episode({
        tvdbEpisodeId: 11412110,
        tmdbSeriesId: 244244,
        tvdbSeriesId: 445068,
        imdbSeriesId: "tt9169516",
      })
    );

    const tvdbConflict = episode({
      tvdbEpisodeId: 11412110,
      tvdbSeriesId: 999999,
    });
    expect(applyCachedMediaIds(tvdbConflict)).toBe(tvdbConflict);

    const imdbConflict = episode({
      tvdbEpisodeId: 11412110,
      imdbSeriesId: "tt0000001",
    });
    expect(applyCachedMediaIds(imdbConflict)).toBe(imdbConflict);
  });

  it("keeps a cache hit when supplied series IDs match the cached values", () => {
    rememberEnrichedMediaIds(
      episode({
        tvdbEpisodeId: 11412110,
        tmdbSeriesId: 244244,
        tvdbSeriesId: 445068,
        imdbSeriesId: "tt9169516",
      })
    );

    expect(
      applyCachedMediaIds(
        episode({
          tvdbEpisodeId: 11412110,
          tvdbSeriesId: 445068,
          imdbSeriesId: "tt9169516",
        })
      )
    ).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 244244,
        tvdbSeriesId: 445068,
        imdbSeriesId: "tt9169516",
      })
    );
  });

  it("excludes title-cache writes when IMDb series identity changes", () => {
    rememberEnrichedMediaIds(
      episode({
        title: "Parent Show",
        year: 2020,
        tvdbEpisodeId: 50,
        tmdbSeriesId: 200,
        imdbSeriesId: "tt-sequel",
      }),
      episode({
        title: "Parent Show",
        year: 2020,
        tvdbEpisodeId: 50,
        imdbSeriesId: "tt-parent",
      })
    );

    expect(
      applyCachedMediaIds(
        episode({
          title: "Parent Show",
          year: 2020,
          tvdbEpisodeId: 51,
          episodeNumber: 2,
        })
      ).tmdbSeriesId
    ).toBeUndefined();
  });

  it("does not reuse sequel mappings under the parent title and year", () => {
    rememberEnrichedMediaIds(
      episode({
        title: "Parent Show",
        year: 2020,
        seasonNumber: 3,
        episodeNumber: 1,
        tvdbEpisodeId: 100,
        tmdbSeriesId: 200,
        tvdbSeriesId: 300,
      }),
      episode({
        title: "Parent Show",
        year: 2020,
        seasonNumber: 3,
        episodeNumber: 1,
        tvdbEpisodeId: 100,
        tvdbSeriesId: 111,
      }),
      { episodeKeyOnly: true }
    );

    expect(
      applyCachedMediaIds(
        episode({
          title: "Parent Show",
          year: 2020,
          seasonNumber: 1,
          episodeNumber: 2,
          tvdbEpisodeId: 101,
        })
      ).tmdbSeriesId
    ).toBeUndefined();

    expect(
      applyCachedMediaIds(
        episode({
          title: "Parent Show",
          year: 2020,
          seasonNumber: 3,
          episodeNumber: 1,
          tvdbEpisodeId: 100,
        })
      )
    ).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 200,
        tvdbSeriesId: 300,
        seasonNumber: 3,
      })
    );
  });

  it("applies remapped season only for episode-key cache hits", () => {
    rememberEnrichedMediaIds(
      episode({
        title: "Berlin",
        year: 2023,
        seasonNumber: 1,
        episodeNumber: 1,
        tvdbEpisodeId: 8865290,
        tmdbSeriesId: 146176,
      }),
      episode({
        title: "Berlin",
        year: 2023,
        seasonNumber: 2,
        episodeNumber: 1,
        tvdbEpisodeId: 8865290,
      })
    );

    expect(
      applyCachedMediaIds(
        episode({
          title: "Berlin",
          year: 2023,
          seasonNumber: 2,
          episodeNumber: 1,
          tvdbEpisodeId: 8865290,
        })
      )
    ).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 146176,
        seasonNumber: 1,
      })
    );

    expect(
      applyCachedMediaIds(
        episode({
          title: "Berlin",
          year: 2023,
          seasonNumber: 2,
          episodeNumber: 2,
          tvdbEpisodeId: 8865291,
        })
      ).tmdbSeriesId
    ).toBeUndefined();
  });

  it("does not reuse a parent-series title cache hit across seasons", () => {
    rememberEnrichedMediaIds(
      episode({
        title: "Berlin",
        year: 2023,
        seasonNumber: 1,
        episodeNumber: 1,
        tvdbEpisodeId: 8865289,
        tmdbSeriesId: 146176,
      })
    );

    expect(
      applyCachedMediaIds(
        episode({
          title: "Berlin",
          year: 2023,
          seasonNumber: 2,
          episodeNumber: 1,
          tvdbEpisodeId: 8865291,
        })
      ).tmdbSeriesId
    ).toBeUndefined();
  });

  it("does not restore a cleared parent tvdbSeriesId from a sequel cache hit", () => {
    rememberEnrichedMediaIds(
      episode({
        title: "Parent Show",
        year: 2020,
        seasonNumber: 3,
        episodeNumber: 1,
        tvdbEpisodeId: 100,
        tmdbSeriesId: 200,
        tvdbSeriesId: undefined,
      }),
      episode({
        title: "Parent Show",
        year: 2020,
        seasonNumber: 3,
        episodeNumber: 1,
        tvdbEpisodeId: 100,
        tvdbSeriesId: 111,
      }),
      { episodeKeyOnly: true }
    );

    expect(
      applyCachedMediaIds(
        episode({
          title: "Parent Show",
          year: 2020,
          seasonNumber: 3,
          episodeNumber: 1,
          tvdbEpisodeId: 100,
          tvdbSeriesId: 111,
        })
      )
    ).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 200,
        tvdbSeriesId: undefined,
      })
    );
  });
});
