import { dataSource } from "@config/database";
import { SyncHistory } from "@entities/SyncHistory";
import { IsNull, Repository, FindOptionsWhere } from "typeorm";

export type SyncMediaIdentifiers = {
  tvdbEpisodeId?: string;
  tvdbMovieId?: string;
  imdbMovieId?: string;
  imdbEpisodeId?: string;
  tmdbMovieId?: string;
  tmdbSeriesId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  mediaTitle?: string;
  year?: number;
};

export class SyncHistoryRepository {
  private repository: Repository<SyncHistory>;

  constructor() {
    this.repository = dataSource.getRepository(SyncHistory);
  }

  async create(history: Partial<SyncHistory>): Promise<SyncHistory> {
    const newHistory = this.repository.create(history);
    return this.repository.save(newHistory);
  }

  async save(history: SyncHistory): Promise<SyncHistory> {
    return this.repository.save(history);
  }

  async findRecent(limit: number): Promise<SyncHistory[]> {
    return this.repository.find({
      relations: { user: true },
      order: {
        syncedAt: "DESC",
      },
      take: limit,
    });
  }

  async findByUser(userId: string, limit: number): Promise<SyncHistory[]> {
    return this.repository.find({
      where: { userId },
      relations: { user: true },
      order: {
        syncedAt: "DESC",
      },
      take: limit,
    });
  }

  async findByUserPaginated(
    userId: string,
    page: number,
    pageSize: number,
    filters?: {
      mediaType?: string;
      success?: boolean;
      source?: string;
    },
    sortBy: string = "syncedAt",
    sortOrder: "ASC" | "DESC" = "DESC"
  ): Promise<{ data: SyncHistory[]; total: number }> {
    const where: FindOptionsWhere<SyncHistory> = { userId };

    if (filters?.mediaType) {
      where.mediaType = filters.mediaType;
    }

    if (filters?.success !== undefined) {
      where.success = filters.success;
    }

    if (
      filters?.source &&
      (filters.source === "plex" ||
        filters.source === "jellyfin" ||
        filters.source === "emby")
    ) {
      where.source = filters.source;
    }

    const validSortFields = ["syncedAt", "mediaTitle", "mediaType", "success"];
    const sortField = validSortFields.includes(sortBy) ? sortBy : "syncedAt";
    const order = sortOrder === "ASC" ? "ASC" : "DESC";

    const [data, total] = await this.repository.findAndCount({
      where,
      relations: { user: true },
      order: {
        [sortField]: order,
      },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    return { data, total };
  }

  async count(): Promise<number> {
    return this.repository.count();
  }

  async countByUser(userId: string): Promise<number> {
    return this.repository.count({ where: { userId } });
  }

  async clearOldByUser(userId: string, keepCount: number): Promise<number> {
    const total = await this.countByUser(userId);
    if (total <= keepCount) {
      return 0;
    }

    const toDelete = total - keepCount;
    const oldest = await this.repository.find({
      where: { userId },
      order: {
        syncedAt: "ASC",
      },
      take: toDelete,
    });

    await this.repository.remove(oldest);
    return oldest.length;
  }

  async clearByUser(userId: string): Promise<void> {
    await this.repository.delete({ userId });
  }

  async findById(id: string, userId?: string): Promise<SyncHistory | null> {
    const where: FindOptionsWhere<SyncHistory> = { id };
    if (userId) {
      where.userId = userId;
    }
    return this.repository.findOne({
      where,
      relations: { user: true },
    });
  }

  async deleteById(id: string, userId: string): Promise<boolean> {
    const result = await this.repository.delete({ id, userId });
    return (result.affected || 0) > 0;
  }

  async deleteByIds(ids: string[], userId: string): Promise<number> {
    const result = await this.repository
      .createQueryBuilder()
      .delete()
      .where("id IN (:...ids)", { ids })
      .andWhere("userId = :userId", { userId })
      .execute();
    return result.affected || 0;
  }

  async clearAll(): Promise<void> {
    await this.repository.clear();
  }

  async hasExistingSync(
    userId: string,
    mediaType: "episode" | "movie",
    identifiers: SyncMediaIdentifiers
  ): Promise<boolean> {
    const baseWhere: FindOptionsWhere<SyncHistory> = {
      userId,
      mediaType,
      success: true,
    };

    if (mediaType === "episode") {
      if (identifiers.tvdbEpisodeId) {
        const existing = await this.repository.findOne({
          where: { ...baseWhere, tvdbEpisodeId: identifiers.tvdbEpisodeId },
        });
        if (existing) return true;
      }
      if (identifiers.imdbEpisodeId) {
        const existing = await this.repository.findOne({
          where: { ...baseWhere, imdbEpisodeId: identifiers.imdbEpisodeId },
        });
        if (existing) return true;
      }
      if (
        identifiers.tmdbSeriesId &&
        identifiers.seasonNumber !== undefined &&
        identifiers.episodeNumber !== undefined
      ) {
        const existing = await this.repository.findOne({
          where: {
            ...baseWhere,
            tmdbSeriesId: identifiers.tmdbSeriesId,
            seasonNumber: identifiers.seasonNumber,
            episodeNumber: identifiers.episodeNumber,
          },
        });
        if (existing) return true;
      }
      if (
        identifiers.seasonNumber !== undefined &&
        identifiers.episodeNumber !== undefined &&
        identifiers.mediaTitle
      ) {
        // When sourceSeasonNumber is set, title matching uses only that value so
        // a remapped S2→S1 row does not also match a different title-only S1.
        const existing = await this.repository.findOne({
          where: [
            {
              ...baseWhere,
              seasonNumber: identifiers.seasonNumber,
              sourceSeasonNumber: IsNull(),
              episodeNumber: identifiers.episodeNumber,
              mediaTitle: identifiers.mediaTitle,
            },
            {
              ...baseWhere,
              sourceSeasonNumber: identifiers.seasonNumber,
              episodeNumber: identifiers.episodeNumber,
              mediaTitle: identifiers.mediaTitle,
            },
          ],
        });
        if (existing) return true;
      }
    }

    if (mediaType === "movie") {
      if (identifiers.tvdbMovieId) {
        const existing = await this.repository.findOne({
          where: { ...baseWhere, tvdbMovieId: identifiers.tvdbMovieId },
        });
        if (existing) return true;
      }
      if (identifiers.imdbMovieId) {
        const existing = await this.repository.findOne({
          where: { ...baseWhere, imdbMovieId: identifiers.imdbMovieId },
        });
        if (existing) return true;
      }
      if (identifiers.tmdbMovieId) {
        const existing = await this.repository.findOne({
          where: { ...baseWhere, tmdbMovieId: identifiers.tmdbMovieId },
        });
        if (existing) return true;
      }
      if (identifiers.mediaTitle && identifiers.year !== undefined) {
        const existing = await this.repository.findOne({
          where: {
            ...baseWhere,
            mediaTitle: identifiers.mediaTitle,
            year: identifiers.year,
          },
        });
        if (existing) return true;
      }
    }

    return false;
  }

  async countSuccessfulDestinationSyncs(
    userId: string,
    destination: string,
    mediaType: "episode" | "movie",
    identifiers: SyncMediaIdentifiers
  ): Promise<number> {
    const destinationPat = `%"${destination}"%`;

    const base = () =>
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.mediaType = :mediaType", { mediaType })
        .andWhere("sync_history.success = :success", { success: true })
        .andWhere("sync_history.destinations LIKE :destinationPat", {
          destinationPat,
        });

    if (mediaType === "episode") {
      if (identifiers.tvdbEpisodeId) {
        const n = await base()
          .andWhere("sync_history.tvdbEpisodeId = :tvdbEpisodeId", {
            tvdbEpisodeId: identifiers.tvdbEpisodeId,
          })
          .getCount();
        if (n > 0) return n;
      }
      if (identifiers.imdbEpisodeId) {
        const n = await base()
          .andWhere("sync_history.imdbEpisodeId = :imdbEpisodeId", {
            imdbEpisodeId: identifiers.imdbEpisodeId,
          })
          .getCount();
        if (n > 0) return n;
      }
      if (
        identifiers.tmdbSeriesId &&
        identifiers.seasonNumber !== undefined &&
        identifiers.episodeNumber !== undefined
      ) {
        const n = await base()
          .andWhere("sync_history.tmdbSeriesId = :tmdbSeriesId", {
            tmdbSeriesId: identifiers.tmdbSeriesId,
          })
          .andWhere("sync_history.seasonNumber = :seasonNumber", {
            seasonNumber: identifiers.seasonNumber,
          })
          .andWhere("sync_history.episodeNumber = :episodeNumber", {
            episodeNumber: identifiers.episodeNumber,
          })
          .getCount();
        if (n > 0) return n;
      }
      if (
        identifiers.seasonNumber !== undefined &&
        identifiers.episodeNumber !== undefined &&
        identifiers.mediaTitle
      ) {
        return await base()
          .andWhere(
            "( (sync_history.sourceSeasonNumber IS NULL AND sync_history.seasonNumber = :seasonNumber) OR sync_history.sourceSeasonNumber = :seasonNumber )",
            { seasonNumber: identifiers.seasonNumber }
          )
          .andWhere("sync_history.episodeNumber = :episodeNumber", {
            episodeNumber: identifiers.episodeNumber,
          })
          .andWhere("sync_history.mediaTitle = :mediaTitle", {
            mediaTitle: identifiers.mediaTitle,
          })
          .getCount();
      }
      return 0;
    }

    if (identifiers.tvdbMovieId) {
      const n = await base()
        .andWhere("sync_history.tvdbMovieId = :tvdbMovieId", {
          tvdbMovieId: identifiers.tvdbMovieId,
        })
        .getCount();
      if (n > 0) return n;
    }
    if (identifiers.imdbMovieId) {
      const n = await base()
        .andWhere("sync_history.imdbMovieId = :imdbMovieId", {
          imdbMovieId: identifiers.imdbMovieId,
        })
        .getCount();
      if (n > 0) return n;
    }
    if (identifiers.tmdbMovieId) {
      const n = await base()
        .andWhere("sync_history.tmdbMovieId = :tmdbMovieId", {
          tmdbMovieId: identifiers.tmdbMovieId,
        })
        .getCount();
      if (n > 0) return n;
    }
    if (identifiers.mediaTitle && identifiers.year !== undefined) {
      return await base()
        .andWhere("sync_history.mediaTitle = :mediaTitle", {
          mediaTitle: identifiers.mediaTitle,
        })
        .andWhere("sync_history.year = :year", { year: identifiers.year })
        .getCount();
    }

    return 0;
  }

  async getStatisticsByUser(userId: string): Promise<{
    total: number;
    successful: number;
    failed: number;
    successRate: number;
    byMediaType: {
      episode: number;
      movie: number;
      series: number;
    };
    bySource: {
      plex: number;
      jellyfin: number;
      emby: number;
    };
    byDestination: {
      trakt: number;
      tvtime: number;
      simkl: number;
      bingers: number;
    };
    byPeriod: {
      today: number;
      thisWeek: number;
      thisMonth: number;
      lastMonth: number;
    };
    topThisMonth: Array<{
      mediaTitle: string;
      mediaType: string;
      count: number;
    }>;
    last30Days: {
      total: number;
      successful: number;
      failed: number;
    };
    pace: {
      usualWeek: number;
      sameDaysLastMonth: number;
    };
    lastSyncedAt: string | null;
    last7Days: number[];
    peakDay: number | null;
    lastFailure: { mediaTitle: string; syncedAt: string } | null;
  }> {
    const now = new Date();

    const startOfToday = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    );
    const utcDay = now.getUTCDay();
    const daysToMonday = utcDay === 0 ? 6 : utcDay - 1;
    const startOfWeek = new Date(startOfToday);
    startOfWeek.setUTCDate(now.getUTCDate() - daysToMonday);
    const startOfMonth = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
    );
    const startOfLastMonth = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)
    );
    const startOf30DaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const startOf28DaysAgo = new Date(now.getTime() - 28 * 24 * 60 * 60 * 1000);
    const lastMonthYear = startOfLastMonth.getUTCFullYear();
    const lastMonthIndex = startOfLastMonth.getUTCMonth();
    const daysInLastMonth = new Date(
      Date.UTC(lastMonthYear, lastMonthIndex + 1, 0)
    ).getUTCDate();
    const sameDaysLastMonthEnd = new Date(
      Date.UTC(
        lastMonthYear,
        lastMonthIndex,
        Math.min(now.getUTCDate(), daysInLastMonth) + 1
      )
    );

    const last7DaysStarts: Date[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(startOfToday);
      d.setUTCDate(now.getUTCDate() - i);
      last7DaysStarts.push(d);
    }

    const [
      total,
      successful,
      failed,
      episodes,
      movies,
      seriesRaw,
      plexCount,
      jellyfinCount,
      embyCount,
      traktCount,
      tvtimeCount,
      simklCount,
      bingersCount,
      today,
      thisWeek,
      thisMonth,
      lastMonth,
      topThisMonthRaw,
      last30DaysTotal,
      last30DaysSuccessful,
      last30DaysFailed,
      last28DaysTotal,
      sameDaysLastMonth,
      latest,
      lastFailureRow,
      recentForPeakDay,
      ...last7DaysCounts
    ] = await Promise.all([
      this.repository.count({ where: { userId } }),
      this.repository.count({ where: { userId, success: true } }),
      this.repository.count({ where: { userId, success: false } }),
      this.repository.count({ where: { userId, mediaType: "episode" } }),
      this.repository.count({ where: { userId, mediaType: "movie" } }),
      this.repository
        .createQueryBuilder("sync_history")
        .select(
          "COUNT(DISTINCT COALESCE(sync_history.tmdbSeriesId, sync_history.mediaTitle))",
          "count"
        )
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.mediaType = :mediaType", {
          mediaType: "episode",
        })
        .getRawOne<{ count: string }>(),
      this.repository.count({
        where: { userId, source: "plex" },
      }),
      this.repository.count({
        where: { userId, source: "jellyfin" },
      }),
      this.repository.count({
        where: { userId, source: "emby" },
      }),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.success = :success", { success: true })
        .andWhere("sync_history.destinations LIKE :traktPat", {
          traktPat: '%"Trakt"%',
        })
        .getCount(),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.success = :success", { success: true })
        .andWhere("sync_history.destinations LIKE :tvtimePat", {
          tvtimePat: '%"TVTime"%',
        })
        .getCount(),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.success = :success", { success: true })
        .andWhere("sync_history.destinations LIKE :simklPat", {
          simklPat: '%"Simkl"%',
        })
        .getCount(),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.success = :success", { success: true })
        .andWhere("sync_history.destinations LIKE :bingersPat", {
          bingersPat: '%"Bingers"%',
        })
        .getCount(),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.syncedAt >= :startOfToday", { startOfToday })
        .getCount(),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.syncedAt >= :startOfWeek", { startOfWeek })
        .getCount(),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.syncedAt >= :startOfMonth", { startOfMonth })
        .getCount(),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.syncedAt >= :startOfLastMonth", {
          startOfLastMonth,
        })
        .andWhere("sync_history.syncedAt < :startOfMonth", { startOfMonth })
        .getCount(),
      this.repository
        .createQueryBuilder("sync_history")
        .select("sync_history.mediaTitle", "mediaTitle")
        .addSelect("sync_history.mediaType", "mediaType")
        .addSelect("COUNT(*)", "count")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.syncedAt >= :startOfMonthTop", {
          startOfMonthTop: startOfMonth,
        })
        .groupBy("sync_history.mediaTitle")
        .addGroupBy("sync_history.mediaType")
        .orderBy("count", "DESC")
        .limit(3)
        .getRawMany<{ mediaTitle: string; mediaType: string; count: string }>(),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.syncedAt >= :startOf30DaysAgo", {
          startOf30DaysAgo,
        })
        .getCount(),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.syncedAt >= :startOf30DaysAgo", {
          startOf30DaysAgo,
        })
        .andWhere("sync_history.success = :success", { success: true })
        .getCount(),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.syncedAt >= :startOf30DaysAgo", {
          startOf30DaysAgo,
        })
        .andWhere("sync_history.success = :successFalse", {
          successFalse: false,
        })
        .getCount(),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.syncedAt >= :startOf28DaysAgo", {
          startOf28DaysAgo,
        })
        .getCount(),
      this.repository
        .createQueryBuilder("sync_history")
        .where("sync_history.userId = :userId", { userId })
        .andWhere("sync_history.syncedAt >= :startOfLastMonth", {
          startOfLastMonth,
        })
        .andWhere("sync_history.syncedAt < :sameDaysLastMonthEnd", {
          sameDaysLastMonthEnd,
        })
        .getCount(),
      this.repository.findOne({
        where: { userId },
        order: { syncedAt: "DESC" },
      }),
      this.repository.findOne({
        where: { userId, success: false },
        order: { syncedAt: "DESC" },
        select: { mediaTitle: true, syncedAt: true },
      }),
      this.repository.find({
        where: { userId },
        select: { syncedAt: true },
        order: { syncedAt: "DESC" },
        take: 2000,
      }),
      ...last7DaysStarts.map((startOfDay) => {
        const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);
        return this.repository
          .createQueryBuilder("sync_history")
          .where("sync_history.userId = :userId", { userId })
          .andWhere("sync_history.syncedAt >= :start", { start: startOfDay })
          .andWhere("sync_history.syncedAt < :end", { end: endOfDay })
          .getCount();
      }),
    ]);

    const successRate = total > 0 ? (successful / total) * 100 : 0;

    const elapsedWeekDays = daysToMonday + 1;
    const usualWeek =
      last28DaysTotal > 0
        ? Math.round((last28DaysTotal / 4) * (elapsedWeekDays / 7) * 10) / 10
        : 0;

    const last7Days = (last7DaysCounts as number[]).slice(0, 7);

    const dayCounts = [0, 0, 0, 0, 0, 0, 0];
    const recentList = Array.isArray(recentForPeakDay) ? recentForPeakDay : [];
    for (const row of recentList) {
      const d = (row.syncedAt as Date).getUTCDay();
      dayCounts[d]++;
    }
    const maxCount = Math.max(...dayCounts);
    const peakDay = maxCount > 0 ? dayCounts.indexOf(maxCount) : null;

    return {
      total,
      successful,
      failed,
      successRate: Math.round(successRate * 100) / 100,
      byMediaType: {
        episode: episodes,
        movie: movies,
        series: Number((seriesRaw as { count?: string } | null)?.count ?? 0),
      },
      bySource: {
        plex: plexCount,
        jellyfin: jellyfinCount,
        emby: embyCount,
      },
      byDestination: {
        trakt: traktCount,
        tvtime: tvtimeCount,
        simkl: simklCount,
        bingers: bingersCount,
      },
      byPeriod: {
        today,
        thisWeek,
        thisMonth,
        lastMonth,
      },
      topThisMonth: (topThisMonthRaw || []).map((row) => ({
        mediaTitle: row.mediaTitle,
        mediaType: row.mediaType,
        count: Number(row.count ?? 0),
      })),
      last30Days: {
        total: last30DaysTotal,
        successful: last30DaysSuccessful,
        failed: last30DaysFailed,
      },
      pace: {
        usualWeek,
        sameDaysLastMonth,
      },
      lastSyncedAt: latest?.syncedAt ? latest.syncedAt.toISOString() : null,
      last7Days,
      peakDay,
      lastFailure:
        lastFailureRow?.mediaTitle != null && lastFailureRow?.syncedAt != null
          ? {
              mediaTitle: lastFailureRow.mediaTitle,
              syncedAt: (lastFailureRow.syncedAt as Date).toISOString(),
            }
          : null,
    };
  }
}
