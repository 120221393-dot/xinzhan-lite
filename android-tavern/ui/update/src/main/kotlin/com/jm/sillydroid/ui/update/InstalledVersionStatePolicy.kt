package com.jm.sillydroid.ui.update

/**
 * 启动时清理更新状态残留的判定（纯函数，便于单测）。
 *
 * 背景：应用内下载更新并安装后，缓存的 availableRelease/downloadState
 * 版本正好等于新装的当前版本。旧逻辑见同版本待安装就整体跳过清理，
 * 更新提示便一直残留，只能清软件缓存。区分「刚装完更新」与
 * 「同版本重新安装待安装」靠 lastSeenVersionName 标记：
 * 上次启动见到的已安装版本与当前不一致（含标记为空，即旧版本
 * 升级上来或首次运行）说明刚发生版本变更，清掉版本 <= 当前版本
 * 的残留并更新标记；标记与当前一致时保留同版本待安装状态，
 * 只清明显过期的（版本 < 当前版本）残留。版本 > 当前版本的
 * 缓存（真有更新）始终保留。
 */
internal data class InstalledVersionCleanupDecision(
    val clearAvailableRelease: Boolean,
    val clearDownloadState: Boolean,
    val updateLastSeenVersionName: Boolean
)

internal fun decideInstalledVersionCleanup(
    currentVersionName: String,
    lastSeenVersionName: String?,
    availableReleaseVersionName: String?,
    downloadStateVersionName: String?
): InstalledVersionCleanupDecision {
    val current = currentVersionName.trim()
    if (current.isBlank()) {
        // 拿不到当前版本时不做任何清理，避免误清待安装状态。
        return InstalledVersionCleanupDecision(
            clearAvailableRelease = false,
            clearDownloadState = false,
            updateLastSeenVersionName = false
        )
    }

    val versionChanged = lastSeenVersionName?.trim()?.ifBlank { null } != current

    fun shouldClear(cachedVersionName: String?): Boolean {
        val cached = cachedVersionName?.trim()?.ifBlank { null } ?: return false
        val comparison = compareAppVersionNames(cached, current)
        return comparison < 0 || (versionChanged && comparison == 0)
    }

    return InstalledVersionCleanupDecision(
        clearAvailableRelease = shouldClear(availableReleaseVersionName),
        clearDownloadState = shouldClear(downloadStateVersionName),
        updateLastSeenVersionName = versionChanged
    )
}

internal fun compareAppVersionNames(left: String, right: String): Int {
    val leftTokens = left.split(Regex("[^0-9A-Za-z]+"))
        .filter { token -> token.isNotBlank() }
    val rightTokens = right.split(Regex("[^0-9A-Za-z]+"))
        .filter { token -> token.isNotBlank() }
    val maxSize = maxOf(leftTokens.size, rightTokens.size)
    for (index in 0 until maxSize) {
        val leftToken = leftTokens.getOrElse(index) { "0" }
        val rightToken = rightTokens.getOrElse(index) { "0" }
        val leftNumber = leftToken.toIntOrNull()
        val rightNumber = rightToken.toIntOrNull()
        val comparison = when {
            leftNumber != null && rightNumber != null -> leftNumber.compareTo(rightNumber)
            leftNumber != null -> 1
            rightNumber != null -> -1
            else -> leftToken.compareTo(rightToken, ignoreCase = true)
        }
        if (comparison != 0) {
            return comparison
        }
    }
    return 0
}
