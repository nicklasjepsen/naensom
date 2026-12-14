BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[LiveSubscription] ADD [highAlertsOn] BIT NOT NULL CONSTRAINT [LiveSubscription_highAlertsOn_df] DEFAULT 1,
[lowAlertsOn] BIT NOT NULL CONSTRAINT [LiveSubscription_lowAlertsOn_df] DEFAULT 1;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

