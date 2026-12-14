BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[LiveReviewCall] (
    [id] NVARCHAR(1000) NOT NULL,
    [subscriptionId] NVARCHAR(64) NOT NULL,
    [nightscoutHost] NVARCHAR(253) NOT NULL,
    [provider] NVARCHAR(20) NOT NULL,
    [model] NVARCHAR(80) NOT NULL,
    [ok] BIT NOT NULL,
    [ms] INT NOT NULL,
    [ts] DATETIME2 NOT NULL CONSTRAINT [LiveReviewCall_ts_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [LiveReviewCall_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [LiveReviewCall_subscriptionId_ts_idx] ON [dbo].[LiveReviewCall]([subscriptionId], [ts]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [LiveReviewCall_nightscoutHost_ts_idx] ON [dbo].[LiveReviewCall]([nightscoutHost], [ts]);

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

