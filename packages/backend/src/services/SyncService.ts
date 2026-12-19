import { SyncHistory } from "@entities/SyncHistory";
import { User } from "@entities/User";
import { createBingersAlternateTitles } from "@integrations/bingers/bingersAlternateTitles";
import { isBingersAuthError } from "@integrations/bingers/BingersApiError";
import {
  BingersCatalogResolver,
  type BingersAlternateTitles,
} from "@integrations/bingers/BingersCatalogResolver";
import { BingersClient } from "@integrations/bingers/BingersClient";
import { BingersSessionManager } from "@integrations/bingers/BingersSessionManager";
import { cookieHeaderFromJar } from "@integrations/bingers/cookieJar";
import {
  ISyncClient,
  ScrobbleResult,
  SyncOptions,
} from "@integrations/common/ISyncClient";
import {
  MEDIA_SERVER_FETCH_TIMEOUT_MS,
  resolveJellyfinAccessToken,
} from "@integrations/jellyfin/jellyfinAccess";
import { SimklClient } from "@integrations/simkl/SimklClient";
import {
  getCachedSimklRewatchIdForEvent,
  isSimklRewatchPlan,
  setCachedSimklRewatchIdForEvent,
} from "@integrations/simkl/simklRewatch";
import { SimklTokenManager } from "@integrations/simkl/SimklTokenManager";
import { TmdbClient } from "@integrations/tmdb/TmdbClient";
import { getTmdbAccessToken } from "@integrations/tmdb/tmdbConfig";
import { isTraktAuthError } from "@integrations/trakt/TraktApiError";
import { TraktClient } from "@integrations/trakt/TraktClient";
import { TraktTokenManager } from "@integrations/trakt/TraktTokenManager";
import { SettingsRepository } from "@repositories/SettingsRepository";
import { SyncHistoryRepository } from "@repositories/SyncHistoryRepository";
import { UserRepository } from "@repositories/UserRepository";
import { MediaEvent, serializeDestinationResults } from "@scroblarr/shared";
import { logger } from "@utils/logger";

import { MediaIdEnricher, needsMediaIdEnrichment } from "./MediaIdEnricher";
import { applyCachedMediaIds } from "./mediaIdEnrichmentCache";
import {
  buildAttemptResult,
  buildGlobalFailureResult,
  getRetryDestinationNamesFromHistory,
  mergeRetryAttemptIntoHistory,
  type SyncAttemptResult,
} from "./syncHistoryDestinationResults";

export type { SyncAttemptResult };

interface SyncDestination {
  name: string;
  client: ISyncClient;
  hasToken: (user: User) => boolean;
  getAccessToken: (user: User) => Promise<string>;
  refreshAccessToken?: (user: User) => Promise<string>;
  getSyncOptions?: (user: User, hasExistingSync: boolean) => SyncOptions;
}

interface SyncEventForUserOptions {
  saveFailedHistory?: boolean;
  destinationNames?: string[];
}

export class SyncService {
  private userRepository: UserRepository;
  private syncHistoryRepository: SyncHistoryRepository;
  private settingsRepository: SettingsRepository;
  private traktTokenManager: TraktTokenManager;
  private simklTokenManager: SimklTokenManager;
  private bingersSessionManager: BingersSessionManager;
  constructor() {
    this.userRepository = new UserRepository();
    this.syncHistoryRepository = new SyncHistoryRepository();
    this.settingsRepository = new SettingsRepository();
    this.traktTokenManager = new TraktTokenManager();
    this.simklTokenManager = new SimklTokenManager();
    this.bingersSessionManager = new BingersSessionManager();
  }

  private async getSyncDestinations(user: User): Promise<SyncDestination[]> {
    const destinations: SyncDestination[] = [];

    if (user.traktClientId && user.traktClientSecret && user.traktAccessToken) {
      try {
        const traktClient = new TraktClient(user.traktClientId);
        destinations.push({
          name: "Trakt",
          client: traktClient,
          hasToken: (u) => !!u.traktAccessToken,
          getAccessToken: async (u) => {
            return await this.traktTokenManager.getValidAccessToken(u.id);
          },
          refreshAccessToken: async (u) => {
            return await this.traktTokenManager.refreshAccessToken(u.id);
          },
        });
      } catch (error) {
        logger.sync.warn(
          { error, userId: user.id },
          "Failed to add Trakt sync destination for user"
        );
      }
    }

    if (user.simklClientId && user.simklAccessToken) {
      try {
        const simklClient = new SimklClient(user.simklClientId);
        destinations.push({
          name: "Simkl",
          client: simklClient,
          hasToken: (u) => !!u.simklAccessToken,
          getAccessToken: async (u) => {
            return await this.simklTokenManager.getValidAccessToken(u.id);
          },
        });
      } catch (error) {
        logger.sync.warn(
          { error, userId: user.id },
          "Failed to add Simkl sync destination for user"
        );
      }
    }

    if (user.bingersCookieJar) {
      try {
        let alternateTitles: BingersAlternateTitles | undefined;
        try {
          const settings = await this.settingsRepository.getAll();
          const tmdbToken = getTmdbAccessToken(settings);
          if (tmdbToken) {
            alternateTitles = createBingersAlternateTitles(
              new TmdbClient(tmdbToken)
            );
          }
        } catch (error) {
          logger.sync.debug(
            { error, userId: user.id },
            "Skipping Bingers TMDB alternate titles; settings unavailable"
          );
        }

        const catalog = new BingersCatalogResolver(alternateTitles);
        destinations.push({
          name: "Bingers",
          client: new BingersClient(catalog),
          hasToken: (u) => !!u.bingersCookieJar,
          getAccessToken: async (u) => {
            const jar = await this.bingersSessionManager.getValidCookieJar(
              u.id
            );
            return cookieHeaderFromJar(jar);
          },
          refreshAccessToken: async (u) => {
            const jar = await this.bingersSessionManager.getValidCookieJar(
              u.id
            );
            return cookieHeaderFromJar(jar);
          },
        });
      } catch (error) {
        logger.sync.warn(
          { error, userId: user.id },
          "Failed to add Bingers sync destination for user"
        );
      }
    }

    return destinations;
  }

  async syncEvent(event: MediaEvent): Promise<void> {
    if (event.event !== "scrobble") {
      return;
    }

    if (event.media.type !== "episode" && event.media.type !== "movie") {
      return;
    }

    let user: User | null;
    if (event.source === "jellyfin" || event.source === "emby") {
      user = await this.userRepository.findByJellyfinUserId(event.userId);
    } else {
      user = await this.userRepository.findBySourceUsername(
        event.source,
        event.userId
      );
    }

    if (!user) {
      logger.sync.error(
        {
          source: event.source,
          userId: event.userId,
          mediaType: event.media.type,
          mediaTitle: event.media.title,
        },
        "User not found for sync event - configuration issue"
      );
      return;
    }

    await this.syncEventForUser(user, event);
  }

  async retryHistoryItem(historyItem: SyncHistory): Promise<SyncAttemptResult> {
    const user = historyItem.user;
    if (!user) {
      throw new Error("User not found for sync history item");
    }

    const retryEvent = this.buildRetryEvent(historyItem);
    const result = await this.syncEventForUser(user, retryEvent, {
      saveFailedHistory: false,
      destinationNames: getRetryDestinationNamesFromHistory(historyItem),
    });

    if (result.success) {
      mergeRetryAttemptIntoHistory(historyItem, result.destinationResults);
      if (result.wasRewatched) {
        historyItem.wasRewatched = true;
      }
      historyItem.retriedAt = new Date();
      await this.syncHistoryRepository.save(historyItem);
    }

    return result;
  }

  /**
   * Retry many history rows. When every selected failure is Simkl-only,
   * items are sent in one (or two, if rewatch modes differ) /sync/history call.
   */
  async retryHistoryItems(
    historyItems: SyncHistory[]
  ): Promise<Array<{ id: string } & SyncAttemptResult>> {
    if (historyItems.length === 0) {
      return [];
    }

    if (
      historyItems.length > 1 &&
      (await this.canBatchSimklRetries(historyItems))
    ) {
      return this.retrySimklHistoryItemsBatch(historyItems);
    }

    const results: Array<{ id: string } & SyncAttemptResult> = [];
    for (const historyItem of historyItems) {
      results.push({
        id: historyItem.id,
        ...(await this.retryHistoryItem(historyItem)),
      });
    }
    return results;
  }

  private buildRetryEvent(historyItem: SyncHistory): MediaEvent {
    const user = historyItem.user;
    const source = historyItem.source;
    const mediaType = historyItem.mediaType;

    if (!user) {
      throw new Error("User not found for sync history item");
    }

    if (source !== "plex" && source !== "jellyfin" && source !== "emby") {
      throw new Error("Sync history item source cannot be retried");
    }

    if (mediaType !== "episode" && mediaType !== "movie") {
      throw new Error("Sync history item media type cannot be retried");
    }

    const sourceUserId =
      source === "jellyfin" || source === "emby"
        ? user.jellyfinUserId
        : user.plexUsername;
    if (!sourceUserId) {
      throw new Error("User is missing the linked media server account");
    }

    return {
      event: "scrobble",
      source,
      userId: sourceUserId,
      timestamp: this.getRetryTimestamp(historyItem),
      media: {
        id: this.getRetryMediaId(historyItem),
        type: mediaType,
        title: historyItem.mediaTitle,
        seasonNumber: historyItem.seasonNumber,
        episodeNumber: historyItem.episodeNumber,
        year: historyItem.year,
        tvdbEpisodeId: this.parseOptionalNumber(historyItem.tvdbEpisodeId),
        tvdbMovieId: this.parseOptionalNumber(historyItem.tvdbMovieId),
        imdbMovieId: historyItem.imdbMovieId,
        imdbEpisodeId: historyItem.imdbEpisodeId,
        tmdbMovieId: this.parseOptionalNumber(historyItem.tmdbMovieId),
        tmdbSeriesId: this.parseOptionalNumber(historyItem.tmdbSeriesId),
        posterUrl: historyItem.posterUrl,
      },
    };
  }

  private async canBatchSimklRetries(
    historyItems: SyncHistory[]
  ): Promise<boolean> {
    const user = historyItems[0]?.user;
    if (!user?.simklAccessToken || !user.simklClientId || !user.enabled) {
      return false;
    }

    let activeDestinations: string[] | undefined;

    for (const historyItem of historyItems) {
      if (!historyItem.user || historyItem.user.id !== user.id) {
        return false;
      }

      const destinationNames = getRetryDestinationNamesFromHistory(historyItem);
      if (destinationNames) {
        if (destinationNames.length !== 1 || destinationNames[0] !== "Simkl") {
          return false;
        }
        continue;
      }

      if (!activeDestinations) {
        const destinations = await this.getSyncDestinations(user);
        activeDestinations = destinations
          .filter((destination) => destination.hasToken(user))
          .map((destination) => destination.name);
      }
      if (
        activeDestinations.length !== 1 ||
        activeDestinations[0] !== "Simkl"
      ) {
        return false;
      }
    }

    return true;
  }

  private async retrySimklHistoryItemsBatch(
    historyItems: SyncHistory[]
  ): Promise<Array<{ id: string } & SyncAttemptResult>> {
    // Caller must only invoke this after canBatchSimklRetries() returns true.
    const user = historyItems[0]!.user!;
    const simklClient = new SimklClient(user.simklClientId!);

    let accessToken: string;
    try {
      accessToken = await this.simklTokenManager.getValidAccessToken(user.id);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown Simkl token error";
      return historyItems.map((historyItem) => ({
        id: historyItem.id,
        ...buildGlobalFailureResult(`Simkl: ${message}`),
      }));
    }

    const prepared: Array<{
      historyItem: SyncHistory;
      event: MediaEvent;
      options: SyncOptions;
    }> = [];
    const preparationFailures = new Map<string, SyncAttemptResult>();

    for (const historyItem of historyItems) {
      try {
        let event = this.buildRetryEvent(historyItem);
        event = await this.enrichMediaIds(event);

        prepared.push({
          historyItem,
          event,
          options: this.buildSimklRewatchOptions(user, event),
        });
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Unknown retry preparation error";
        preparationFailures.set(
          historyItem.id,
          buildGlobalFailureResult(message)
        );
      }
    }

    const batchResultsById = new Map<string, SyncAttemptResult>();

    if (prepared.length > 0) {
      const batchResults = await simklClient.scrobbleMany(
        prepared.map((item) => ({
          event: item.event,
          options: item.options,
        })),
        accessToken
      );

      for (let index = 0; index < prepared.length; index++) {
        const item = prepared[index]!;
        const batchResult = batchResults[index];
        const syncResults =
          batchResult?.success === true
            ? [{ destination: "Simkl", success: true as const }]
            : [
                {
                  destination: "Simkl",
                  success: false as const,
                  error:
                    batchResult?.success === false
                      ? batchResult.error.message
                      : "Unknown Simkl error",
                },
              ];

        const attemptResult = buildAttemptResult(syncResults);
        if (batchResult?.success === true) {
          attemptResult.wasRewatched = batchResult.result.wasRewatched;
          if (typeof batchResult.result.simklRewatchId === "number") {
            setCachedSimklRewatchIdForEvent(
              user.id,
              item.event,
              batchResult.result.simklRewatchId
            );
          }
        }

        if (attemptResult.success) {
          mergeRetryAttemptIntoHistory(
            item.historyItem,
            attemptResult.destinationResults
          );
          if (attemptResult.wasRewatched) {
            item.historyItem.wasRewatched = true;
          }
          item.historyItem.retriedAt = new Date();
          try {
            await this.syncHistoryRepository.save(item.historyItem);
          } catch (error) {
            // Simkl already accepted the write; keep returning success so the
            // client does not retry and create duplicate history entries.
            logger.sync.error(
              {
                error,
                userId: user.id,
                historyId: item.historyItem.id,
                mediaTitle: item.event.media.title,
              },
              "Failed to save Simkl batch retry history - data loss risk"
            );
          }
        }

        batchResultsById.set(item.historyItem.id, attemptResult);
      }
    }

    return historyItems.map((historyItem) => {
      const preparationFailure = preparationFailures.get(historyItem.id);
      if (preparationFailure) {
        return { id: historyItem.id, ...preparationFailure };
      }

      return {
        id: historyItem.id,
        ...batchResultsById.get(historyItem.id)!,
      };
    });
  }

  private getRetryTimestamp(historyItem: SyncHistory): Date {
    if (!historyItem.syncedAt) {
      return new Date();
    }

    const timestamp = new Date(historyItem.syncedAt);
    return Number.isFinite(timestamp.getTime()) ? timestamp : new Date();
  }

  private parseOptionalNumber(value?: string): number | undefined {
    if (!value) {
      return undefined;
    }

    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  private getRetryMediaId(historyItem: SyncHistory): string {
    const mediaId =
      historyItem.originalMediaId ||
      historyItem.tvdbEpisodeId ||
      historyItem.tvdbMovieId ||
      historyItem.imdbEpisodeId ||
      historyItem.imdbMovieId;

    if (!mediaId) {
      throw new Error("Sync history item original media id is unavailable");
    }

    return mediaId;
  }

  private async syncEventForUser(
    user: User,
    event: MediaEvent,
    options: SyncEventForUserOptions = {}
  ): Promise<SyncAttemptResult> {
    const saveFailedHistory = options.saveFailedHistory ?? true;

    if (!user.enabled) {
      logger.sync.warn(
        {
          userId: user.id,
          username:
            event.source === "plex" ? user.plexUsername : user.jellyfinUsername,
          mediaType: event.media.type,
          mediaTitle: event.media.title,
        },
        "User is disabled, skipping sync"
      );
      if (saveFailedHistory) {
        const failureResult = buildGlobalFailureResult(
          "User account is disabled"
        );
        await this.saveSyncHistory(user.id, event, failureResult, false);
      }
      return buildGlobalFailureResult("User account is disabled");
    }

    const syncDestinations = await this.getSyncDestinations(user);

    const targetDestinationNames = options.destinationNames;
    const availableDestinations = syncDestinations.filter((dest) => {
      if (
        targetDestinationNames &&
        !targetDestinationNames.includes(dest.name)
      ) {
        return false;
      }

      return dest.hasToken(user);
    });

    if (availableDestinations.length === 0) {
      logger.sync.warn(
        {
          userId: user.id,
          username:
            event.source === "plex" ? user.plexUsername : user.jellyfinUsername,
          mediaType: event.media.type,
          mediaTitle: event.media.title,
        },
        "User has no sync destinations configured, skipping sync"
      );
      if (saveFailedHistory) {
        const failureResult = buildGlobalFailureResult(
          "No sync destinations configured"
        );
        await this.saveSyncHistory(user.id, event, failureResult, false);
      }
      return buildGlobalFailureResult("No sync destinations configured");
    }

    const userIdentifier =
      event.source === "plex" ? user.plexUsername : user.jellyfinUsername;

    const sourceSeasonNumber =
      event.media.type === "episode" ? event.media.seasonNumber : undefined;
    event = await this.enrichMediaIds(event);

    const mediaIdentifiers = {
      ...this.mediaExternalIds(event.media),
      seasonNumber: event.media.seasonNumber,
      episodeNumber: event.media.episodeNumber,
      mediaTitle: event.media.title,
      year: event.media.year,
    };

    const hasExistingSync = await this.syncHistoryRepository.hasExistingSync(
      user.id,
      event.media.type,
      mediaIdentifiers
    );

    const syncResults: Array<{
      destination: string;
      success: boolean;
      error?: string;
    }> = [];

    let bingersWasRewatch = false;
    let simklWasRewatch = false;

    for (const destination of availableDestinations) {
      try {
        logger.sync.debug(
          {
            username: userIdentifier,
            mediaType: event.media.type,
            mediaTitle: event.media.title,
            destination: destination.name,
          },
          `Syncing to ${destination.name}`
        );

        const accessToken = await destination.getAccessToken(user);
        let options = destination.getSyncOptions
          ? destination.getSyncOptions(user, hasExistingSync)
          : {};

        if (destination.name === "Bingers") {
          const priorPlays =
            await this.syncHistoryRepository.countSuccessfulDestinationSyncs(
              user.id,
              "Bingers",
              event.media.type,
              mediaIdentifiers
            );
          const allowRewatch =
            event.media.type === "movie"
              ? !!user.bingersMarkMoviesAsRewatched
              : !!user.bingersMarkEpisodesAsRewatched;

          if (priorPlays > 0 && !allowRewatch) {
            logger.sync.debug(
              {
                username: userIdentifier,
                mediaType: event.media.type,
                mediaTitle: event.media.title,
                destination: destination.name,
              },
              "Skipping Bingers sync; item already synced to Bingers and rewatch is disabled"
            );
            continue;
          }

          options = {
            markMoviesAsRewatched: allowRewatch && event.media.type === "movie",
            markEpisodesAsRewatched:
              allowRewatch && event.media.type === "episode",
            bingersLocalPlayCount: priorPlays > 0 ? priorPlays + 1 : undefined,
          };
        }

        if (destination.name === "Simkl") {
          options = {
            ...options,
            ...this.buildSimklRewatchOptions(user, event),
          };
        }

        const scrobbleResult = await this.scrobbleWithOptionalAuthRetry(
          destination,
          user,
          event,
          accessToken,
          options
        );

        if (destination.name === "Bingers" && scrobbleResult?.wasRewatched) {
          bingersWasRewatch = true;
        }

        if (destination.name === "Simkl") {
          if (scrobbleResult?.wasRewatched) {
            simklWasRewatch = true;
          }
          if (typeof scrobbleResult?.simklRewatchId === "number") {
            setCachedSimklRewatchIdForEvent(
              user.id,
              event,
              scrobbleResult.simklRewatchId
            );
          }
        }

        const mediaInfo =
          event.media.type === "episode"
            ? event.media.tvdbEpisodeId
              ? `TVDB ID: ${event.media.tvdbEpisodeId}`
              : `S${event.media.seasonNumber}E${event.media.episodeNumber}`
            : event.media.tvdbMovieId
              ? `TVDB ID: ${event.media.tvdbMovieId}`
              : event.media.year
                ? `${event.media.title} (${event.media.year})`
                : event.media.title;

        logger.sync.info(
          {
            username: userIdentifier,
            mediaType: event.media.type,
            mediaTitle: event.media.title,
            mediaInfo,
            destination: destination.name,
          },
          `Scrobbled ${event.media.title} to ${destination.name}`
        );

        syncResults.push({ destination: destination.name, success: true });
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Unknown error";

        logger.sync.error(
          {
            error,
            userId: user.id,
            username: userIdentifier,
            source: event.source,
            mediaType: event.media.type,
            mediaTitle: event.media.title,
            destination: destination.name,
            tvdbEpisodeId: event.media.tvdbEpisodeId,
            tvdbMovieId: event.media.tvdbMovieId,
          },
          `Failed to sync to ${destination.name}`
        );

        syncResults.push({
          destination: destination.name,
          success: false,
          error: errorMessage,
        });
      }
    }

    const attemptResult = buildAttemptResult(syncResults);
    const wasRewatched =
      (bingersWasRewatch && attemptResult.destinations.includes("Bingers")) ||
      (simklWasRewatch && attemptResult.destinations.includes("Simkl"));
    attemptResult.wasRewatched = wasRewatched;

    if (saveFailedHistory) {
      await this.saveSyncHistory(
        user.id,
        event,
        attemptResult,
        wasRewatched,
        sourceSeasonNumber
      );
    }

    return attemptResult;
  }

  private async saveSyncHistory(
    userId: string,
    event: MediaEvent,
    attemptResult: SyncAttemptResult,
    wasRewatched?: boolean,
    sourceSeasonNumber?: number
  ): Promise<void> {
    try {
      let posterUrl = event.media.posterUrl;
      if (
        (event.source === "jellyfin" || event.source === "emby") &&
        event.media.type === "episode" &&
        event.metadata?.itemId
      ) {
        const settings = await this.settingsRepository.getAll();
        if (settings.jellyfinHost) {
          try {
            const { JellyfinClient } =
              await import("@integrations/jellyfin/JellyfinClient");
            const jellyfinClient = new JellyfinClient(
              settings.jellyfinHost,
              undefined,
              event.source === "emby" || settings.mediaBrowserType === "emby"
                ? "emby"
                : "jellyfin"
            );
            const user = await this.userRepository.findById(userId);
            const accessToken = resolveJellyfinAccessToken(
              user?.jellyfinAccessToken,
              settings
            );

            if (accessToken && event.media.seasonNumber !== undefined) {
              const itemId = event.metadata.itemId as string;
              const seasonPosterUrl = await jellyfinClient.getSeasonPosterUrl(
                accessToken,
                itemId,
                event.media.seasonNumber,
                AbortSignal.timeout(MEDIA_SERVER_FETCH_TIMEOUT_MS)
              );
              if (seasonPosterUrl) {
                posterUrl = seasonPosterUrl;
              }
            }
          } catch {
            void 0;
          }
        }
      }

      const remappedSourceSeason =
        sourceSeasonNumber !== undefined &&
        event.media.seasonNumber !== undefined &&
        sourceSeasonNumber !== event.media.seasonNumber
          ? sourceSeasonNumber
          : undefined;

      await this.syncHistoryRepository.create({
        userId,
        mediaType: event.media.type,
        mediaTitle: event.media.title,
        source: event.source,
        originalMediaId: event.media.id,
        ...this.mediaExternalIds(event.media),
        posterUrl,
        seasonNumber: event.media.seasonNumber,
        sourceSeasonNumber: remappedSourceSeason,
        episodeNumber: event.media.episodeNumber,
        year: event.media.year,
        success: attemptResult.success,
        errorMessage: attemptResult.errorMessage,
        wasRewatched: wasRewatched ?? false,
        destinations:
          attemptResult.destinations.length > 0
            ? JSON.stringify(attemptResult.destinations)
            : undefined,
        destinationResults: serializeDestinationResults(
          attemptResult.destinationResults
        ),
      });

      const limitSetting =
        await this.settingsRepository.get("syncHistoryLimit");
      const limit = limitSetting ? parseInt(limitSetting, 10) : 100;

      await this.syncHistoryRepository.clearOldByUser(userId, limit);
    } catch (error) {
      logger.sync.error(
        { error, userId, mediaTitle: event.media.title },
        "Failed to save sync history - data loss risk"
      );
    }
  }

  private async scrobbleWithOptionalAuthRetry(
    destination: SyncDestination,
    user: User,
    event: MediaEvent,
    accessToken: string,
    options: SyncOptions
  ): Promise<ScrobbleResult | void> {
    try {
      return await destination.client.scrobble(event, accessToken, options);
    } catch (error) {
      if (!destination.refreshAccessToken) {
        throw error;
      }

      const canRetryTrakt = isTraktAuthError(error);
      const canRetryBingers =
        destination.name === "Bingers" && isBingersAuthError(error);
      if (!canRetryTrakt && !canRetryBingers) {
        throw error;
      }

      const refreshedToken = await destination.refreshAccessToken(user);
      return await destination.client.scrobble(event, refreshedToken, options);
    }
  }

  private mediaExternalIds(media: MediaEvent["media"]) {
    return {
      tvdbEpisodeId: media.tvdbEpisodeId?.toString(),
      tvdbMovieId: media.tvdbMovieId?.toString(),
      imdbMovieId: media.imdbMovieId,
      imdbEpisodeId: media.imdbEpisodeId,
      tmdbMovieId: media.tmdbMovieId?.toString(),
      tmdbSeriesId: media.tmdbSeriesId?.toString(),
    };
  }

  private buildSimklRewatchOptions(
    user: User,
    event: MediaEvent
  ): Pick<
    SyncOptions,
    "markMoviesAsRewatched" | "markEpisodesAsRewatched" | "simklRewatchId"
  > {
    const planAllowsRewatch = isSimklRewatchPlan(user.simklAccountType);
    const allowRewatch =
      planAllowsRewatch &&
      (event.media.type === "movie"
        ? !!user.simklMarkMoviesAsRewatched
        : !!user.simklMarkEpisodesAsRewatched);
    const pinnedRewatchId = allowRewatch
      ? getCachedSimklRewatchIdForEvent(user.id, event)
      : undefined;

    return {
      markMoviesAsRewatched: allowRewatch && event.media.type === "movie",
      markEpisodesAsRewatched: allowRewatch && event.media.type === "episode",
      simklRewatchId: pinnedRewatchId,
    };
  }

  private async enrichMediaIds(event: MediaEvent): Promise<MediaEvent> {
    const seededMedia = applyCachedMediaIds(event.media);
    const seededEvent =
      seededMedia === event.media ? event : { ...event, media: seededMedia };

    if (!needsMediaIdEnrichment(seededEvent.media)) {
      return seededEvent;
    }

    const settings = await this.settingsRepository.getAll();
    const tmdbToken = getTmdbAccessToken(settings);
    if (!tmdbToken) {
      logger.sync.debug(
        {
          mediaTitle: seededEvent.media.title,
          mediaType: seededEvent.media.type,
        },
        "Skipping media ID enrichment; TMDB access token not configured"
      );
      return seededEvent;
    }

    const enricher = new MediaIdEnricher(new TmdbClient(tmdbToken));
    const enrichedMedia = await enricher.enrich(seededEvent.media);
    if (enrichedMedia === seededEvent.media) {
      return seededEvent;
    }

    return {
      ...seededEvent,
      media: enrichedMedia,
    };
  }
}
