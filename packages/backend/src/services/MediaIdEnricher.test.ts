import { TmdbRateLimitError } from "@integrations/tmdb/TmdbApiError";
import { TmdbClient } from "@integrations/tmdb/TmdbClient";
import type { MediaItem } from "@scroblarr/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearMediaIdEnrichmentCache,
  MediaIdEnricher,
  needsMediaIdEnrichment,
} from "./MediaIdEnricher";

vi.mock("@utils/logger", () => ({
  logger: {
    sync: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  },
}));

afterEach(() => {
  clearMediaIdEnrichmentCache();
});

function episode(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: "episode-1",
    type: "episode",
    title: "Berlin and the Lady with an Ermine",
    seasonNumber: 2,
    episodeNumber: 1,
    ...overrides,
  };
}

function episodeWithKnownImdb(overrides: Partial<MediaItem> = {}): MediaItem {
  return episode({
    title: "Berlin",
    tmdbSeriesId: 146176,
    imdbEpisodeId: "tt-known-episode",
    seasonNumber: 1,
    episodeNumber: 1,
    ...overrides,
  });
}

describe("needsMediaIdEnrichment", () => {
  it("is true when an episode or movie has no external IDs", () => {
    expect(needsMediaIdEnrichment(episode())).toBe(true);
    expect(
      needsMediaIdEnrichment({
        id: "m1",
        type: "movie",
        title: "Interstellar",
      })
    ).toBe(true);
  });

  it("is false when identifiers are already present", () => {
    expect(
      needsMediaIdEnrichment(episode({ tvdbEpisodeId: 123, tmdbSeriesId: 1 }))
    ).toBe(false);
    expect(
      needsMediaIdEnrichment({
        id: "m1",
        type: "movie",
        title: "Interstellar",
        tmdbMovieId: 1,
      })
    ).toBe(false);
  });

  it("enriches episodes missing a TVDB episode ID even when TMDB/year exist", () => {
    expect(needsMediaIdEnrichment(episode({ tmdbSeriesId: 99 }))).toBe(true);
    expect(needsMediaIdEnrichment(episode({ year: 2020 }))).toBe(true);
    expect(needsMediaIdEnrichment(episode({ imdbEpisodeId: "tt1" }))).toBe(
      true
    );
    expect(
      needsMediaIdEnrichment(episode({ imdbEpisodeId: "tt1", year: 2020 }))
    ).toBe(true);
  });

  it("enriches episodes that have a TVDB episode ID but no TMDB series ID", () => {
    expect(needsMediaIdEnrichment(episode({ tvdbEpisodeId: 123 }))).toBe(true);
    expect(
      needsMediaIdEnrichment(episode({ tvdbEpisodeId: 123, year: 2020 }))
    ).toBe(true);
    expect(
      needsMediaIdEnrichment(
        episode({ tvdbEpisodeId: 123, tvdbSeriesId: 1, year: 2020 })
      )
    ).toBe(true);
    expect(needsMediaIdEnrichment(episode({ year: Number.NaN }))).toBe(true);
    expect(
      needsMediaIdEnrichment(
        episode({ year: null as unknown as number | undefined })
      )
    ).toBe(true);
  });

  it("is false for unsupported media types", () => {
    expect(
      needsMediaIdEnrichment({
        id: "x",
        type: "clip",
        title: "Clip",
      } as unknown as MediaItem)
    ).toBe(false);
  });
});

describe("MediaIdEnricher", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enriches episode IDs from TMDB and remaps season for single-season shows", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 308014,
          name: "Berlin and the Lady with an Ermine",
          originalName: "Berlín y la dama del armiño",
          firstAirDate: "2026-05-15",
        },
      ]),
      getEpisodeExternalIds: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ imdbId: "tt999", tvdbId: 555 }),
      hasTvSeason: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 308014,
        numberOfSeasons: 1,
      }),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(episode());

    expect(enriched).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 308014,
        seasonNumber: 1,
        episodeNumber: 1,
        imdbEpisodeId: "tt999",
        tvdbEpisodeId: 555,
      })
    );
    expect(client.getEpisodeExternalIds).toHaveBeenCalledWith(308014, 2, 1);
    expect(client.getEpisodeExternalIds).toHaveBeenCalledWith(308014, 1, 1);
  });

  it("enriches episode TMDB series ID from a TVDB series ID when year is missing", async () => {
    const client = {
      findSeriesIdByExternalId: vi.fn().mockResolvedValue(86423),
      getEpisodeExternalIds: vi.fn().mockResolvedValue({ tvdbId: 9300505 }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      getTvShowDetails: vi.fn(),
      searchTv: vi.fn(),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Locke & Key",
        seasonNumber: 1,
        episodeNumber: 1,
        tvdbSeriesId: 361594,
      })
    );

    expect(enriched).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 86423,
        tvdbSeriesId: 361594,
      })
    );
    expect(client.findSeriesIdByExternalId).toHaveBeenCalledWith(
      "361594",
      "tvdb_id"
    );
    expect(client.searchTv).not.toHaveBeenCalled();
  });

  it("enriches episode TMDB series ID from a TVDB episode ID", async () => {
    const client = {
      findSeriesIdByEpisodeExternalId: vi.fn().mockResolvedValue(86423),
      getEpisodeExternalIds: vi.fn().mockResolvedValue({ tvdbId: 9300505 }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      getTvShowDetails: vi.fn(),
      searchTv: vi.fn(),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Locke & Key",
        seasonNumber: 1,
        episodeNumber: 1,
        tvdbEpisodeId: 9300505,
      })
    );

    expect(enriched).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 86423,
        tvdbEpisodeId: 9300505,
      })
    );
    expect(client.findSeriesIdByEpisodeExternalId).toHaveBeenCalledWith(
      "9300505",
      "tvdb_id"
    );
    expect(client.searchTv).not.toHaveBeenCalled();
  });

  it("enriches episode TMDB series ID from an IMDb series ID when year is missing", async () => {
    const client = {
      findSeriesIdByExternalId: vi.fn().mockResolvedValue(86423),
      getEpisodeExternalIds: vi.fn().mockResolvedValue({ imdbId: "tt9288032" }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      getTvShowDetails: vi.fn(),
      searchTv: vi.fn(),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Locke & Key",
        seasonNumber: 1,
        episodeNumber: 1,
        imdbSeriesId: "tt9288030",
      })
    );

    expect(enriched).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 86423,
        imdbSeriesId: "tt9288030",
      })
    );
    expect(client.findSeriesIdByExternalId).toHaveBeenCalledWith(
      "tt9288030",
      "imdb_id"
    );
    expect(client.searchTv).not.toHaveBeenCalled();
  });

  it("enriches episode TMDB series ID from an IMDb episode ID", async () => {
    const client = {
      findSeriesIdByEpisodeExternalId: vi.fn().mockResolvedValue(86423),
      getEpisodeExternalIds: vi.fn().mockResolvedValue({ imdbId: "tt9288032" }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      getTvShowDetails: vi.fn(),
      searchTv: vi.fn(),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Locke & Key",
        seasonNumber: 1,
        episodeNumber: 1,
        imdbEpisodeId: "tt9288032",
      })
    );

    expect(enriched).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 86423,
        imdbEpisodeId: "tt9288032",
      })
    );
    expect(client.findSeriesIdByEpisodeExternalId).toHaveBeenCalledWith(
      "tt9288032",
      "imdb_id"
    );
    expect(client.searchTv).not.toHaveBeenCalled();
  });

  it("falls back to episode external ID when series-level lookup misses", async () => {
    const client = {
      findSeriesIdByExternalId: vi.fn().mockResolvedValue(null),
      findSeriesIdByEpisodeExternalId: vi.fn().mockResolvedValue(86423),
      getEpisodeExternalIds: vi.fn().mockResolvedValue({ tvdbId: 9300505 }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      getTvShowDetails: vi.fn(),
      searchTv: vi.fn(),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Locke & Key",
        seasonNumber: 1,
        episodeNumber: 1,
        tvdbSeriesId: 361594,
        tvdbEpisodeId: 9300505,
      })
    );

    expect(client.findSeriesIdByExternalId).toHaveBeenCalledWith(
      "361594",
      "tvdb_id"
    );
    expect(client.findSeriesIdByEpisodeExternalId).toHaveBeenCalledWith(
      "9300505",
      "tvdb_id"
    );
    expect(client.searchTv).not.toHaveBeenCalled();
    expect(enriched).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 86423,
        tvdbEpisodeId: 9300505,
      })
    );
  });

  it("falls back to title search when external ID lookup misses", async () => {
    const client = {
      findSeriesIdByExternalId: vi.fn().mockResolvedValue(null),
      findSeriesIdByEpisodeExternalId: vi.fn().mockResolvedValue(null),
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 86423,
          name: "Locke & Key",
          firstAirDate: "2020-02-07",
          popularity: 20,
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockResolvedValue({ tvdbId: 9300505 }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      getTvShowDetails: vi.fn(),
      getTvRecommendations: vi.fn(),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Locke & Key",
        seasonNumber: 1,
        episodeNumber: 1,
        tvdbSeriesId: 361594,
        tvdbEpisodeId: 9300505,
      })
    );

    expect(client.findSeriesIdByExternalId).toHaveBeenCalledWith(
      "361594",
      "tvdb_id"
    );
    expect(client.findSeriesIdByEpisodeExternalId).toHaveBeenCalledWith(
      "9300505",
      "tvdb_id"
    );
    expect(client.searchTv).toHaveBeenCalledWith("Locke & Key", undefined);
    expect(enriched).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 86423,
        tvdbEpisodeId: 9300505,
      })
    );
  });

  it("falls back to title search when external ID resolves but episode does not", async () => {
    const client = {
      findSeriesIdByEpisodeExternalId: vi.fn().mockResolvedValue(86423),
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 99999,
          name: "Locke & Key",
          firstAirDate: "2020-02-07",
          popularity: 20,
        },
      ]),
      getEpisodeExternalIds: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ tvdbId: 9300505 }),
      hasTvSeason: vi.fn().mockResolvedValue(false),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 86423,
        name: "Locke & Key",
        numberOfSeasons: 2,
      }),
      getTvRecommendations: vi.fn().mockResolvedValue([]),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Locke & Key",
        seasonNumber: 1,
        episodeNumber: 1,
        imdbEpisodeId: "tt9288032",
      })
    );

    expect(client.findSeriesIdByEpisodeExternalId).toHaveBeenCalledWith(
      "tt9288032",
      "imdb_id"
    );
    expect(client.searchTv).toHaveBeenCalledWith("Locke & Key", undefined);
    expect(enriched).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 99999,
        tvdbEpisodeId: 9300505,
      })
    );
  });

  it("keeps the original season when TMDB has that season", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 146176,
          name: "Berlin",
          originalName: "Berlín",
          firstAirDate: "2023-12-29",
          popularity: 20,
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockResolvedValue({
        imdbId: "tt111",
        tvdbId: 777,
      }),
      hasTvSeason: vi.fn(),
      getTvShowDetails: vi.fn(),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Berlin",
        seasonNumber: 2,
        episodeNumber: 1,
      })
    );

    expect(enriched).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 146176,
        seasonNumber: 2,
        tvdbEpisodeId: 777,
        imdbEpisodeId: "tt111",
      })
    );
    expect(client.getTvShowDetails).not.toHaveBeenCalled();
  });

  it("ignores non-exact title matches like Babylon Berlin", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 146176,
          name: "Berlin",
          originalName: "Berlín",
          firstAirDate: "2023-12-29",
          popularity: 20,
        },
        {
          id: 66980,
          name: "Babylon Berlin",
          originalName: "Babylon Berlin",
          firstAirDate: "2017-10-13",
          popularity: 25,
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockImplementation(async (id: number) => {
        if (id === 146176) {
          return null;
        }
        return { imdbId: "tt5753668", tvdbId: 6361964 };
      }),
      hasTvSeason: vi
        .fn()
        .mockImplementation(async (id: number, season: number) => {
          return id === 66980 && season === 2;
        }),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 146176,
        name: "Berlin",
        numberOfSeasons: 1,
      }),
      getTvRecommendations: vi.fn().mockResolvedValue([]),
    } as unknown as TmdbClient;

    const media = episode({
      title: "Berlin",
      seasonNumber: 2,
      episodeNumber: 1,
    });
    const enricher = new MediaIdEnricher(client);
    await expect(enricher.enrich(media)).resolves.toBe(media);
    expect(client.getEpisodeExternalIds).not.toHaveBeenCalledWith(
      66980,
      expect.anything(),
      expect.anything()
    );
  });

  it("resolves old Berlin S2 matches via TMDB sequel recommendations", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 146176,
          name: "Berlin",
          originalName: "Berlín",
          firstAirDate: "2023-12-29",
          popularity: 20,
        },
      ]),
      findSeriesIdByExternalId: vi.fn().mockResolvedValue(null),
      getEpisodeExternalIds: vi.fn().mockImplementation(async (id: number) => {
        if (id === 308014) {
          return { imdbId: "tt31397887", tvdbId: 10597958 };
        }
        return null;
      }),
      getTvExternalIds: vi.fn().mockImplementation(async (id: number) => {
        if (id === 308014) {
          return { tvdbId: 449521 };
        }
        return null;
      }),
      hasTvSeason: vi
        .fn()
        .mockImplementation(async (id: number, season: number) => {
          return id === 308014 && season === 1;
        }),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 146176,
        numberOfSeasons: 1,
      }),
      getTvRecommendations: vi.fn().mockResolvedValue([
        {
          id: 218351,
          name: "The Gold",
          firstAirDate: "2023-02-12",
        },
        {
          id: 308014,
          name: "Berlin and the Lady with an Ermine",
          originalName: "Berlín y la dama del armiño",
          firstAirDate: "2026-05-15",
          popularity: 5,
        },
      ]),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Berlin",
        seasonNumber: 2,
        episodeNumber: 1,
        tvdbSeriesId: 413033,
      })
    );

    expect(enriched).toEqual(
      expect.objectContaining({
        title: "Berlin",
        seasonNumber: 1,
        episodeNumber: 1,
        tmdbSeriesId: 308014,
        tvdbSeriesId: 449521,
        imdbEpisodeId: "tt31397887",
        tvdbEpisodeId: 10597958,
      })
    );
  });

  it("clears parent tvdbSeriesId when sequel external IDs omit TVDB", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 146176,
          name: "Berlin",
          firstAirDate: "2023-12-29",
          popularity: 20,
        },
      ]),
      findSeriesIdByExternalId: vi.fn().mockResolvedValue(null),
      getEpisodeExternalIds: vi.fn().mockImplementation(async (id: number) => {
        if (id === 308014) {
          return { imdbId: "tt31397887", tvdbId: 10597958 };
        }
        return null;
      }),
      getTvExternalIds: vi.fn().mockResolvedValue({ imdbId: "tt-sequel" }),
      hasTvSeason: vi
        .fn()
        .mockImplementation(async (id: number, season: number) => {
          return id === 308014 && season === 1;
        }),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 146176,
        numberOfSeasons: 1,
      }),
      getTvRecommendations: vi.fn().mockResolvedValue([
        {
          id: 308014,
          name: "Berlin and the Lady with an Ermine",
          firstAirDate: "2026-05-15",
          popularity: 5,
        },
      ]),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Berlin",
        seasonNumber: 2,
        episodeNumber: 1,
        tvdbSeriesId: 413033,
      })
    );

    expect(enriched.tmdbSeriesId).toBe(308014);
    expect(enriched.tvdbSeriesId).toBeUndefined();
  });

  it("keeps sequel remapping when getTvExternalIds fails", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 146176,
          name: "Berlin",
          firstAirDate: "2023-12-29",
          popularity: 20,
        },
      ]),
      findSeriesIdByExternalId: vi.fn().mockResolvedValue(null),
      getEpisodeExternalIds: vi.fn().mockImplementation(async (id: number) => {
        if (id === 308014) {
          return { imdbId: "tt31397887", tvdbId: 10597958 };
        }
        return null;
      }),
      getTvExternalIds: vi.fn().mockRejectedValue(new Error("TMDB down")),
      hasTvSeason: vi
        .fn()
        .mockImplementation(async (id: number, season: number) => {
          return id === 308014 && season === 1;
        }),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 146176,
        numberOfSeasons: 1,
      }),
      getTvRecommendations: vi.fn().mockResolvedValue([
        {
          id: 308014,
          name: "Berlin and the Lady with an Ermine",
          firstAirDate: "2026-05-15",
          popularity: 5,
        },
      ]),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Berlin",
        seasonNumber: 2,
        episodeNumber: 1,
        tvdbSeriesId: 413033,
      })
    );

    expect(enriched).toEqual(
      expect.objectContaining({
        seasonNumber: 1,
        tmdbSeriesId: 308014,
        imdbEpisodeId: "tt31397887",
        tvdbEpisodeId: 10597958,
      })
    );
    expect(enriched.tvdbSeriesId).toBeUndefined();
  });

  it("skips sequel matches whose IMDb conflicts with the known episode IMDb", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 146176,
          name: "Berlin",
          firstAirDate: "2023-12-29",
          popularity: 20,
        },
      ]),
      findSeriesIdByEpisodeExternalId: vi.fn().mockResolvedValue(null),
      getEpisodeExternalIds: vi.fn().mockImplementation(async (id: number) => {
        if (id === 308014) {
          return { imdbId: "tt-other-episode", tvdbId: 10597958 };
        }
        return null;
      }),
      hasTvSeason: vi
        .fn()
        .mockImplementation(async (id: number, season: number) => {
          return id === 308014 && season === 1;
        }),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 146176,
        numberOfSeasons: 1,
      }),
      getTvRecommendations: vi.fn().mockResolvedValue([
        {
          id: 308014,
          name: "Berlin and the Lady with an Ermine",
          popularity: 5,
        },
      ]),
    } as unknown as TmdbClient;

    const media = episode({
      title: "Berlin",
      seasonNumber: 2,
      episodeNumber: 1,
      imdbEpisodeId: "tt-known-episode",
    });
    await expect(new MediaIdEnricher(client).enrich(media)).resolves.toBe(
      media
    );
    expect(client.getEpisodeExternalIds).toHaveBeenCalledWith(308014, 1, 1);
  });

  it("boosts TV search hits whose first air year matches the episode year", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 1,
          name: "Berlin",
          firstAirDate: "2010-01-01",
          popularity: 50,
        },
        {
          id: 146176,
          name: "Berlin",
          firstAirDate: "2023-12-29",
          popularity: 5,
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockImplementation(async (id: number) => {
        if (id === 146176) {
          return { imdbId: "tt111", tvdbId: 777 };
        }
        return null;
      }),
      hasTvSeason: vi.fn().mockImplementation(async (id: number) => {
        return id === 146176;
      }),
      getTvShowDetails: vi.fn(),
      getTvRecommendations: vi.fn().mockResolvedValue([]),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Berlin",
        seasonNumber: 1,
        episodeNumber: 1,
        year: 2023,
      })
    );

    expect(enriched.tmdbSeriesId).toBe(146176);
    expect(client.getEpisodeExternalIds).toHaveBeenNthCalledWith(
      1,
      146176,
      1,
      1
    );
  });

  it("skips sequel recommendations that do not contain the episode season", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 146176,
          name: "Berlin",
          originalName: "Berlín",
          firstAirDate: "2023-12-29",
          popularity: 20,
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockResolvedValue(null),
      hasTvSeason: vi.fn().mockResolvedValue(false),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 146176,
        name: "Berlin",
        numberOfSeasons: 1,
      }),
      getTvRecommendations: vi.fn().mockResolvedValue([
        {
          id: 218351,
          name: "The Gold",
          popularity: 10,
        },
      ]),
    } as unknown as TmdbClient;

    const media = episode({
      title: "Berlin",
      seasonNumber: 2,
      episodeNumber: 1,
    });
    const enricher = new MediaIdEnricher(client);
    await expect(enricher.enrich(media)).resolves.toBe(media);
  });

  it("skips season-existence-only sequel matches without title continuation", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 146176,
          name: "Berlin",
          originalName: "Berlín",
          firstAirDate: "2023-12-29",
          popularity: 20,
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockResolvedValue(null),
      hasTvSeason: vi
        .fn()
        .mockImplementation(async (id: number, season: number) => {
          // Parent lacks S2; unrelated recommendation has S1 existence only.
          if (id === 146176) {
            return season === 1;
          }
          return id === 218351 && season === 1;
        }),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 146176,
        name: "Berlin",
        numberOfSeasons: 1,
      }),
      getTvRecommendations: vi.fn().mockResolvedValue([
        {
          id: 218351,
          name: "The Gold",
          popularity: 10,
        },
      ]),
    } as unknown as TmdbClient;

    const media = episode({
      title: "Berlin",
      seasonNumber: 2,
      episodeNumber: 1,
    });
    const enricher = new MediaIdEnricher(client);
    await expect(enricher.enrich(media)).resolves.toBe(media);
  });

  it("does not remap short parent titles like Berlin to season 1", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 146176,
          name: "Berlin",
          originalName: "Berlín",
          firstAirDate: "2023-12-29",
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockResolvedValue(null),
      hasTvSeason: vi.fn().mockResolvedValue(false),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 146176,
        name: "Berlin",
        numberOfSeasons: 1,
      }),
      getTvRecommendations: vi.fn().mockResolvedValue([]),
    } as unknown as TmdbClient;

    const media = episode({
      title: "Berlin",
      seasonNumber: 2,
      episodeNumber: 1,
    });
    const enricher = new MediaIdEnricher(client);
    await expect(enricher.enrich(media)).resolves.toBe(media);
  });

  it("returns null when remapped season does not exist on TMDB", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 308014,
          name: "Berlin and the Lady with an Ermine",
          firstAirDate: "2026-05-15",
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockResolvedValue(null),
      hasTvSeason: vi.fn().mockResolvedValue(false),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 308014,
        numberOfSeasons: 1,
      }),
      getTvRecommendations: vi.fn().mockResolvedValue([]),
    } as unknown as TmdbClient;

    const media = episode();
    const enricher = new MediaIdEnricher(client);
    await expect(enricher.enrich(media)).resolves.toBe(media);
  });

  it("enriches with series ID when season exists but episode external IDs are missing", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 146176,
          name: "Berlin",
          originalName: "Berlín",
          firstAirDate: "2023-12-29",
          popularity: 20,
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockResolvedValue(null),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      getTvShowDetails: vi.fn(),
    } as unknown as TmdbClient;

    const media = episode({
      title: "Berlin",
      seasonNumber: 1,
      episodeNumber: 1,
    });
    const enricher = new MediaIdEnricher(client);
    await expect(enricher.enrich(media)).resolves.toEqual(
      expect.objectContaining({
        tmdbSeriesId: 146176,
        seasonNumber: 1,
        episodeNumber: 1,
      })
    );
  });

  it("skips episode enrichment when title or season/episode numbers are missing", async () => {
    const client = {
      searchTv: vi.fn(),
    } as unknown as TmdbClient;
    const enricher = new MediaIdEnricher(client);

    await expect(enricher.enrich(episode({ title: "" }))).resolves.toEqual(
      episode({ title: "" })
    );
    await expect(
      enricher.enrich(episode({ seasonNumber: undefined }))
    ).resolves.toEqual(episode({ seasonNumber: undefined }));
    expect(client.searchTv).not.toHaveBeenCalled();
  });

  it("enriches movie IDs from TMDB search", async () => {
    const client = {
      searchMovie: vi.fn().mockResolvedValue([
        {
          id: 999,
          title: "Interstellar",
          releaseDate: "2010-01-01",
        },
        {
          id: 157336,
          title: "Wrong",
          originalTitle: "Interstellar",
          releaseDate: "2014-11-05",
          popularity: 50,
        },
      ]),
      getMovieExternalIds: vi.fn().mockResolvedValue({
        imdbId: "tt0816692",
      }),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich({
      id: "movie-1",
      type: "movie",
      title: "Interstellar",
      year: 2014,
    });

    expect(enriched).toEqual(
      expect.objectContaining({
        tmdbMovieId: 157336,
        imdbMovieId: "tt0816692",
      })
    );
    expect(enriched.tvdbMovieId).toBeUndefined();
  });

  it("leaves movies unchanged when title is missing or TMDB finds no exact match", async () => {
    const client = {
      searchMovie: vi.fn().mockResolvedValue([
        {
          id: 1,
          title: "Something Else",
          releaseDate: "2014-01-01",
        },
      ]),
    } as unknown as TmdbClient;
    const enricher = new MediaIdEnricher(client);

    await expect(
      enricher.enrich({ id: "m", type: "movie", title: "" })
    ).resolves.toEqual({ id: "m", type: "movie", title: "" });
    await expect(
      enricher.enrich({
        id: "m",
        type: "movie",
        title: "Interstellar",
        year: 2014,
      })
    ).resolves.toEqual({
      id: "m",
      type: "movie",
      title: "Interstellar",
      year: 2014,
    });
  });

  it("leaves media unchanged when TMDB finds no match", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([]),
    } as unknown as TmdbClient;

    const media = episode();
    const enricher = new MediaIdEnricher(client);
    await expect(enricher.enrich(media)).resolves.toBe(media);
  });

  it("enriches TMDB series ID from a TVDB episode ID even when year is present", async () => {
    const client = {
      searchTv: vi.fn(),
      findSeriesIdByEpisodeExternalId: vi.fn().mockResolvedValue(146176),
      getEpisodeExternalIds: vi.fn().mockResolvedValue({
        imdbId: "tt16304556",
        tvdbId: 8865290,
      }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      getTvShowDetails: vi.fn(),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Berlin",
        year: 2023,
        seasonNumber: 1,
        episodeNumber: 1,
        tvdbEpisodeId: 8865290,
      })
    );

    expect(enriched).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 146176,
        tvdbEpisodeId: 8865290,
        imdbEpisodeId: "tt16304556",
      })
    );
    expect(client.findSeriesIdByEpisodeExternalId).toHaveBeenCalledWith(
      "8865290",
      "tvdb_id"
    );
    expect(client.searchTv).not.toHaveBeenCalled();
  });

  it("falls back to title search when TVDB episode find misses and year is present", async () => {
    const client = {
      findSeriesIdByEpisodeExternalId: vi.fn().mockResolvedValue(null),
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 244244,
          name: "Run Away",
          firstAirDate: "2026-01-01",
          popularity: 20,
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockResolvedValue({ tvdbId: 11412111 }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      getTvShowDetails: vi.fn(),
      getTvRecommendations: vi.fn(),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Run Away",
        year: 2026,
        seasonNumber: 1,
        episodeNumber: 7,
        tvdbEpisodeId: 11412111,
      })
    );

    expect(client.findSeriesIdByEpisodeExternalId).toHaveBeenCalledWith(
      "11412111",
      "tvdb_id"
    );
    expect(client.searchTv).toHaveBeenCalledWith("Run Away", 2026);
    expect(enriched).toEqual(
      expect.objectContaining({
        tmdbSeriesId: 244244,
        tvdbEpisodeId: 11412111,
      })
    );
  });

  it("reuses cached series IDs for later episodes of the same show", async () => {
    const client = {
      searchTv: vi.fn(),
      findSeriesIdByEpisodeExternalId: vi.fn().mockResolvedValue(244244),
      getEpisodeExternalIds: vi.fn().mockResolvedValue({ tvdbId: 11412110 }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      getTvShowDetails: vi.fn(),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    await enricher.enrich(
      episode({
        title: "Run Away",
        year: 2026,
        seasonNumber: 1,
        episodeNumber: 6,
        tvdbEpisodeId: 11412110,
      })
    );

    const second = await enricher.enrich(
      episode({
        title: "Run Away",
        year: 2026,
        seasonNumber: 1,
        episodeNumber: 7,
        tvdbEpisodeId: 11412111,
      })
    );

    expect(second.tmdbSeriesId).toBe(244244);
    expect(client.findSeriesIdByEpisodeExternalId).toHaveBeenCalledTimes(1);
    expect(client.searchTv).not.toHaveBeenCalled();
  });

  it("skips episode enrichment when TMDB series ID is already present", async () => {
    const client = {
      searchTv: vi.fn(),
      findSeriesIdByEpisodeExternalId: vi.fn(),
      getEpisodeExternalIds: vi.fn(),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const media = episode({
      title: "Berlin",
      year: 2023,
      seasonNumber: 1,
      episodeNumber: 1,
      tvdbEpisodeId: 8865290,
      tmdbSeriesId: 146176,
    });

    await expect(enricher.enrich(media)).resolves.toBe(media);
    expect(client.searchTv).not.toHaveBeenCalled();
    expect(client.findSeriesIdByEpisodeExternalId).not.toHaveBeenCalled();
    expect(client.getEpisodeExternalIds).not.toHaveBeenCalled();
  });

  it("still enriches episodes when year is null or NaN", async () => {
    const searchTv = vi.fn().mockResolvedValue([
      {
        id: 146176,
        name: "Berlin",
        firstAirDate: "2023-12-29",
        popularity: 20,
      },
    ]);
    const client = {
      searchTv,
      getEpisodeExternalIds: vi.fn().mockResolvedValue({
        imdbId: "tt999",
        tvdbId: 555,
      }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      getTvShowDetails: vi.fn(),
      getTvRecommendations: vi.fn(),
    } as unknown as TmdbClient;
    const enricher = new MediaIdEnricher(client);

    for (const year of [null, Number.NaN] as const) {
      clearMediaIdEnrichmentCache();
      searchTv.mockClear();
      const media = episode({
        title: "Berlin",
        seasonNumber: 1,
        episodeNumber: 1,
        year: year as unknown as number | undefined,
      });
      const enriched = await enricher.enrich(media);
      expect(searchTv).toHaveBeenCalledWith("Berlin", year);
      expect(enriched).toEqual(
        expect.objectContaining({
          tmdbSeriesId: 146176,
          imdbEpisodeId: "tt999",
          tvdbEpisodeId: 555,
        })
      );
    }
  });

  it("prefers year-matched TV results when ranking candidates without webhook year", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 1,
          name: "Berlin",
          firstAirDate: "2010-01-01",
          popularity: 100,
        },
        {
          id: 146176,
          name: "Berlin",
          originalName: "Berlín",
          firstAirDate: "2023-12-29",
          popularity: 1,
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockImplementation(async (id: number) => {
        if (id === 146176) {
          return { imdbId: "tt16304556", tvdbId: 8865290 };
        }
        return null;
      }),
      hasTvSeason: vi.fn().mockResolvedValue(false),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 1,
        numberOfSeasons: 1,
      }),
      getTvRecommendations: vi.fn().mockResolvedValue([]),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(
      episode({
        title: "Berlin",
        seasonNumber: 1,
        episodeNumber: 1,
      })
    );

    expect(enriched.tmdbSeriesId).toBe(146176);
    expect(client.getEpisodeExternalIds).toHaveBeenCalledWith(146176, 1, 1);
  });

  it("handles TMDB rate limits and generic enrichment failures", async () => {
    const rateLimited = {
      searchTv: vi.fn().mockRejectedValue(new TmdbRateLimitError()),
    } as unknown as TmdbClient;
    const genericFailure = {
      searchTv: vi.fn().mockRejectedValue(new Error("network")),
    } as unknown as TmdbClient;

    const media = episode();
    await expect(new MediaIdEnricher(rateLimited).enrich(media)).resolves.toBe(
      media
    );
    await expect(
      new MediaIdEnricher(genericFailure).enrich(media)
    ).resolves.toBe(media);
  });

  it("returns media unchanged from enrich when IDs are already present", async () => {
    const client = {
      searchTv: vi.fn(),
      searchMovie: vi.fn(),
    } as unknown as TmdbClient;
    const enricher = new MediaIdEnricher(client);
    const media = episode({
      tmdbSeriesId: 146176,
      tvdbEpisodeId: 8865290,
      year: 2023,
    });

    await expect(enricher.enrich(media)).resolves.toBe(media);
    expect(client.searchTv).not.toHaveBeenCalled();
    expect(client.searchMovie).not.toHaveBeenCalled();
  });

  it("rejects a TVDB episode ID when TMDB IMDb conflicts with the known IMDb", async () => {
    const client = {
      getEpisodeExternalIds: vi.fn().mockResolvedValue({
        imdbId: "tt-other-episode",
        tvdbId: 999001,
      }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      findSeriesIdByEpisodeExternalId: vi.fn().mockResolvedValue(146176),
      searchTv: vi.fn().mockResolvedValue([]),
    } as unknown as TmdbClient;

    const media = episodeWithKnownImdb();
    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(media);

    expect(enriched).toBe(media);
    expect(enriched.tvdbEpisodeId).toBeUndefined();
    expect(client.findSeriesIdByEpisodeExternalId).toHaveBeenCalledWith(
      "tt-known-episode",
      "imdb_id"
    );
  });

  it("resolves via known IMDb when the TMDB series S/E mapping conflicts", async () => {
    const client = {
      getEpisodeExternalIds: vi
        .fn()
        .mockResolvedValueOnce({
          imdbId: "tt-other-episode",
          tvdbId: 999001,
        })
        .mockResolvedValueOnce({
          imdbId: "tt-known-episode",
          tvdbId: 888002,
        }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      findSeriesIdByEpisodeExternalId: vi.fn().mockResolvedValue(99999),
      searchTv: vi.fn(),
    } as unknown as TmdbClient;

    const enricher = new MediaIdEnricher(client);
    const enriched = await enricher.enrich(episodeWithKnownImdb());

    expect(enriched.tmdbSeriesId).toBe(99999);
    expect(enriched.tvdbEpisodeId).toBe(888002);
    expect(enriched.imdbEpisodeId).toBe("tt-known-episode");
    expect(client.getEpisodeExternalIds).toHaveBeenNthCalledWith(
      2,
      99999,
      1,
      1
    );
  });

  it("does not recurse IMDb fallback when the alternate series also conflicts", async () => {
    const client = {
      getEpisodeExternalIds: vi.fn().mockResolvedValue({
        imdbId: "tt-other-episode",
        tvdbId: 999001,
      }),
      hasTvSeason: vi.fn().mockResolvedValue(true),
      findSeriesIdByEpisodeExternalId: vi.fn().mockResolvedValue(99999),
      searchTv: vi.fn().mockResolvedValue([]),
    } as unknown as TmdbClient;

    const media = episodeWithKnownImdb();
    const enriched = await new MediaIdEnricher(client).enrich(media);

    expect(enriched).toBe(media);
    expect(client.getEpisodeExternalIds).toHaveBeenCalledTimes(2);
    expect(client.findSeriesIdByEpisodeExternalId).toHaveBeenCalledTimes(1);
  });

  it("reuses season-existence lookups within a single enrichment run", async () => {
    const hasTvSeason = vi.fn().mockResolvedValue(false);
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 146176,
          name: "Berlin",
          firstAirDate: "2023-12-29",
          popularity: 20,
        },
        {
          id: 146176,
          name: "Berlin",
          firstAirDate: "2023-12-29",
          popularity: 19,
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockResolvedValue(null),
      hasTvSeason,
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 146176,
        name: "Berlin",
        numberOfSeasons: 1,
      }),
      getTvRecommendations: vi.fn().mockResolvedValue([]),
    } as unknown as TmdbClient;

    const media = episode({
      title: "Berlin",
      seasonNumber: 2,
      episodeNumber: 1,
    });
    const enricher = new MediaIdEnricher(client);
    await expect(enricher.enrich(media)).resolves.toBe(media);

    // Same series/season is checked for both duplicate candidates; second hit uses cache.
    expect(hasTvSeason).toHaveBeenCalledTimes(1);
    expect(hasTvSeason).toHaveBeenCalledWith(146176, 2);
  });

  it("skips sequel lookup when requested season exists on the parent show", async () => {
    const client = {
      searchTv: vi.fn().mockResolvedValue([
        {
          id: 146176,
          name: "Berlin",
          firstAirDate: "2023-12-29",
          popularity: 20,
        },
      ]),
      getEpisodeExternalIds: vi.fn().mockResolvedValue(null),
      hasTvSeason: vi.fn().mockResolvedValue(false),
      getTvShowDetails: vi.fn().mockResolvedValue({
        id: 146176,
        name: "Berlin",
        numberOfSeasons: 2,
      }),
      getTvRecommendations: vi.fn(),
    } as unknown as TmdbClient;

    const media = episode({
      title: "Berlin",
      seasonNumber: 2,
      episodeNumber: 1,
    });
    const enricher = new MediaIdEnricher(client);
    await expect(enricher.enrich(media)).resolves.toBe(media);
    expect(client.getTvRecommendations).not.toHaveBeenCalled();
  });
});
