import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

export class AddSyncHistorySourceSeasonNumber0000000000013 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.addColumn(
      "sync_history",
      new TableColumn({
        name: "sourceSeasonNumber",
        type: "integer",
        isNullable: true,
      })
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn("sync_history", "sourceSeasonNumber");
  }
}
