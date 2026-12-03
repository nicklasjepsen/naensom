BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[LiveSubscription] ADD [fallingFastMgdl] INT,
[lastTrendAt] DATETIME2,
[lastTrendKind] NVARCHAR(10),
[risingFastMgdl] INT;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

