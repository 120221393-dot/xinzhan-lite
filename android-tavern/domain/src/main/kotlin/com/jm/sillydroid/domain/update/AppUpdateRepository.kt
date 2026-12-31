package com.jm.sillydroid.domain.update

import com.jm.sillydroid.core.model.update.AppDownloadRecord
import com.jm.sillydroid.core.model.update.AppDownloadState
import com.jm.sillydroid.core.model.update.AppUpdateRequestConfig
import com.jm.sillydroid.core.model.update.AvailableAppRelease

interface AppUpdateRepository {
    fun cachedAvailableRelease(): AvailableAppRelease?
    fun cachedDownloadState(): AppDownloadState?
    var checkErrorMessage: String?

    /**
     * 上次启动时见到的已安装版本号。启动时与当前版本不一致（包括为空，
     * 即旧版本升级上来或首次运行）说明刚完成一次版本变更，
     * 此时应清掉版本 <= 当前版本的更新提示/下载状态残留并删除安装包；
     * 一致则保留同版本「重新安装」的待安装状态。
     */
    var lastSeenVersionName: String?
    fun cacheAvailableRelease(release: AvailableAppRelease?)
    suspend fun fetchLatestAvailableRelease(config: AppUpdateRequestConfig): AvailableAppRelease?
    suspend fun startDownload(release: AvailableAppRelease): AppDownloadState
    suspend fun startOrResumeDownload(release: AvailableAppRelease): AppDownloadState
    fun inspectDownloadState(release: AvailableAppRelease, verifyCompleteApk: Boolean = true): AppDownloadRecord
    fun updateDownloadProgress(record: AppDownloadRecord): AppDownloadState?
    fun cleanupDownloadCache(currentRelease: AvailableAppRelease?): AppDownloadCacheCleanupResult
    fun queryDownloadRecord(downloadId: Long): AppDownloadRecord
    fun verifyDownloadedApk(downloadState: AppDownloadState): Boolean
    fun markDownloadVerified(downloadState: AppDownloadState): AppDownloadState
    fun downloadedApkPath(downloadState: AppDownloadState): String
    fun clearAvailableRelease()
    fun clearDownloadState(removeDownload: Boolean)

    /**
     * 5.2: 进程内去重闸门。
     * 当 [MainActivity] 与 [BootstrapSettingsActivity] 同时订阅
     * `DOWNLOAD_COMPLETE` 广播并各自调用安装 Intent 时，
     * 首次调用返回 true，同一 downloadId 在去重窗口内的后续调用返回 false。
     */
    fun claimInstallerLaunch(downloadId: Long): Boolean
}

interface AppUpdateStateRepository {
    var availableRelease: AvailableAppRelease?
    var downloadState: AppDownloadState?
    var checkErrorMessage: String?
    var lastSeenVersionName: String?
}

data class AppDownloadCacheCleanupResult(
    val scannedFileCount: Int,
    val deletedFileCount: Int,
    val freedBytes: Long
)
