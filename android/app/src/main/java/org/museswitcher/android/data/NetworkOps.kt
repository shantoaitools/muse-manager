package org.museswitcher.android.data

import android.content.Context
import kotlinx.serialization.Serializable
import java.util.UUID

/**
 * Standalone Muse Network operations state for Android.
 *
 * This mirrors the desktop/mobile operations concepts (businesses, experts,
 * schedules, decisions, audit, kill switch and autonomy) without depending on
 * a paired computer. It is intentionally persisted separately from the main
 * account store, as JSON in SharedPreferences, so operations data can evolve
 * without migrating account/project persistence.
 */

@Serializable
data class OpsBusiness(
    val id: String = UUID.randomUUID().toString(),
    val name: String = "",
)

@Serializable
data class OpsExpert(
    val id: String = UUID.randomUUID().toString(),
    val name: String = "",
    val role: String = "",
    val responsibility: String = "",
    val businessId: String = "",
    val accountId: String = "",
    val templateId: String = "",
    val paused: Boolean = false,
    val createdAtMs: Long = System.currentTimeMillis(),
)

@Serializable
data class OpsDecision(
    val id: String = UUID.randomUUID().toString(),
    val title: String = "",
    val detail: String = "",
    val businessId: String = "",
    /** pending | approved | rejected */
    val status: String = "pending",
    val createdAtMs: Long = System.currentTimeMillis(),
    val decidedAtMs: Long = 0L,
)

@Serializable
data class OpsSchedule(
    val id: String = UUID.randomUUID().toString(),
    val title: String = "",
    val businessId: String = "",
    val expertId: String = "",
    /** daily | weekly | once */
    val cadence: String = "weekly",
    val enabled: Boolean = true,
    val nextRunMs: Long = 0L,
    val createdAtMs: Long = System.currentTimeMillis(),
)

@Serializable
data class OpsAuditEntry(
    val id: String = UUID.randomUUID().toString(),
    val message: String = "",
    val atMs: Long = System.currentTimeMillis(),
)

@Serializable
data class OpsSettings(
    val killSwitch: Boolean = false,
    /** off | manual | autopilot */
    val autonomy: String = "manual",
)

@Serializable
data class NetworkOpsState(
    val businesses: List<OpsBusiness> = listOf(OpsBusiness(id = "main", name = "Main Business")),
    val experts: List<OpsExpert> = emptyList(),
    val schedules: List<OpsSchedule> = emptyList(),
    val decisions: List<OpsDecision> = emptyList(),
    val audit: List<OpsAuditEntry> = emptyList(),
    val settings: OpsSettings = OpsSettings(),
)

data class OpsExpertTemplate(
    val id: String,
    val name: String,
    val role: String,
    val responsibility: String,
)

val OPS_EXPERT_TEMPLATES: List<OpsExpertTemplate> = listOf(
    OpsExpertTemplate(
        "chief-of-staff", "Chief of Staff", "Chief of Staff",
        "Coordinate the team, track priorities, surface blockers and prepare decision briefs.",
    ),
    OpsExpertTemplate(
        "marketing", "Marketing Expert", "Marketing",
        "Plan campaigns, content calendars and growth experiments; report results.",
    ),
    OpsExpertTemplate(
        "sales", "Sales Expert", "Sales",
        "Qualify leads, draft outreach and follow-ups, and keep the pipeline moving.",
    ),
    OpsExpertTemplate(
        "support", "Support Expert", "Customer Support",
        "Draft customer replies, summarise recurring issues and escalate urgent cases.",
    ),
    OpsExpertTemplate(
        "finance", "Finance Expert", "Finance",
        "Track income and expenses, flag unusual spend and prepare simple summaries.",
    ),
    OpsExpertTemplate(
        "operations", "Operations Expert", "Operations",
        "Keep recurring processes on schedule and document standard operating procedures.",
    ),
    OpsExpertTemplate(
        "content", "Content Expert", "Content",
        "Research, outline and draft articles, scripts and social posts.",
    ),
    OpsExpertTemplate(
        "research", "Research Expert", "Research",
        "Gather sources, compare options and produce evidence-backed briefs.",
    ),
)

fun NetworkOpsState.withOpsAudit(message: String): NetworkOpsState =
    copy(audit = (listOf(OpsAuditEntry(message = message)) + audit).take(200))

/** Next run timestamp for a simple cadence, relative to [fromMs]. */
fun opsNextRunMs(cadence: String, fromMs: Long = System.currentTimeMillis()): Long {
    val dayMs = 24L * 60L * 60L * 1000L
    return fromMs + when (cadence.lowercase()) {
        "daily" -> dayMs
        "once" -> dayMs
        else -> 7L * dayMs // weekly
    }
}

/** Task completion across projects, as a 0..100 percentage. */
fun opsTaskCompletionPercent(projects: List<NetworkProject>): Int {
    val tasks = projects.flatMap { it.tasks }
    if (tasks.isEmpty()) return 0
    val done = tasks.count { it.status == NETWORK_TASK_DONE }
    return (done * 100) / tasks.size
}

/** Completion for one expert, derived from tasks assigned to their account. */
fun opsExpertCompletionPercent(expert: OpsExpert, projects: List<NetworkProject>): Int {
    if (expert.accountId.isBlank()) return 0
    val tasks = projects.flatMap { it.tasks }.filter { it.assigneeAccountId == expert.accountId }
    if (tasks.isEmpty()) return 0
    val done = tasks.count { it.status == NETWORK_TASK_DONE }
    return (done * 100) / tasks.size
}

class NetworkOpsStore(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun load(): NetworkOpsState {
        val raw = prefs.getString(KEY_STATE_JSON, null) ?: return NetworkOpsState()
        return try {
            MuseJson.decodeFromString(NetworkOpsState.serializer(), raw)
        } catch (_: Exception) {
            NetworkOpsState()
        }
    }

    fun save(state: NetworkOpsState) {
        val json = MuseJson.encodeToString(NetworkOpsState.serializer(), state)
        prefs.edit().putString(KEY_STATE_JSON, json).apply()
    }

    companion object {
        private const val PREFS_NAME = "muse_network_ops_v1"
        private const val KEY_STATE_JSON = "state_json"
    }
}
