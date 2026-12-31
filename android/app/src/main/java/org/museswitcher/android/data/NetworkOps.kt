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

/** The 15-expert business team, offered as one-click team creation. */
val OPS_BUSINESS_TEAM_TEMPLATES: List<OpsExpertTemplate> = listOf(
    OpsExpertTemplate("sales-offer-expert", "Sales & Offer Expert", "Sales & Offer Expert",
        "Owns offers, pricing promotions and sales pushes: plans campaigns, checks margins, and reports what each offer actually sold."),
    OpsExpertTemplate("pa-personal-assistant", "PA (Personal Assistant)", "PA (Personal Assistant)",
        "Personal assistant to the owner: daily briefings, reminders, inbox and calendar follow-ups, and chasing open items until they close."),
    OpsExpertTemplate("pos-expert", "POS Expert", "POS Expert",
        "Keeps point-of-sale data clean: checks orders, payments and stock entries for mismatches and reports fixes needed."),
    OpsExpertTemplate("seo-expert", "SEO Expert", "SEO Expert",
        "Owns search visibility: keyword research, product and collection page optimisation, titles, structure and internal links."),
    OpsExpertTemplate("ads-expert", "Ads Expert", "Ads Expert",
        "Runs paid ads: campaign setup, budgets, creative testing, and reporting cost per result with clear next actions."),
    OpsExpertTemplate("tracking-expert", "Tracking Expert", "Tracking Expert",
        "Owns analytics and conversion tracking: pixels, events and server-side tracking, verifying every key event fires correctly."),
    OpsExpertTemplate("daily-audit-expert", "Daily Audit Expert", "Daily Audit Expert",
        "Runs the daily audit: yesterday's sales, orders, ads and issues in one short report with anything abnormal flagged first."),
    OpsExpertTemplate("customer-care-expert", "Customer Care Expert", "Customer Care Expert",
        "Handles customer questions and comments: drafts replies, spots recurring complaints, and escalates urgent cases fast."),
    OpsExpertTemplate("hr-expert", "HR Expert", "HR Expert",
        "Supports hiring and people operations: job posts, candidate screening summaries, attendance and team follow-ups."),
    OpsExpertTemplate("shopify-store-expert", "Shopify Store Expert", "Shopify Store Expert",
        "Owns the Shopify store: product uploads, stock and price checks, collections, and keeping listings complete and accurate."),
    OpsExpertTemplate("creative-expert", "Creative Expert", "Creative Expert",
        "Produces ad and product creative: concepts, copy, image briefs and variations, then reviews what performs best."),
    OpsExpertTemplate("ui-ux-expert", "UI/UX Expert", "UI/UX Expert",
        "Improves store and page experience: layout, clarity, mobile usability and checkout friction, with concrete fix lists."),
    OpsExpertTemplate("automation-expert", "Automation Expert", "Automation Expert",
        "Builds and maintains automations: order flows, notifications, reports and repetitive tasks turned into reliable systems."),
    OpsExpertTemplate("website-hosting-expert", "Website & Hosting Expert", "Website & Hosting Expert",
        "Keeps websites and hosting healthy: uptime, speed, domains, SSL and backups, with issues reported before customers notice."),
    OpsExpertTemplate("cro-expert", "CRO Expert", "CRO Expert",
        "Owns conversion rate optimisation: funnel analysis, A/B test ideas, landing page improvements and measured results."),
)

/** Business-team templates not already represented (by name or role). */
fun missingBusinessTeamTemplates(existing: List<OpsExpert>): List<OpsExpertTemplate> {
    val have = existing.flatMap { listOf(it.name.trim().lowercase(), it.role.trim().lowercase()) }
        .filter { it.isNotEmpty() }.toSet()
    return OPS_BUSINESS_TEAM_TEMPLATES.filter {
        it.name.lowercase() !in have && it.role.lowercase() !in have
    }
}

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

/**
 * Completion for one expert, derived from tasks assigned to their account.
 * Null when there is no work record yet, so the UI shows "No work record"
 * instead of a misleading 0%.
 */
fun opsExpertCompletionPercent(expert: OpsExpert, projects: List<NetworkProject>): Int? {
    if (expert.accountId.isBlank()) return null
    val tasks = projects.flatMap { it.tasks }.filter { it.assigneeAccountId == expert.accountId }
    if (tasks.isEmpty()) return null
    val done = tasks.count { it.status == NETWORK_TASK_DONE }
    return (done * 100) / tasks.size
}

/**
 * The expert's current task for directory cards: most recent running task
 * assigned to their account, else most recent pending one. Null when there
 * is no pending task on record.
 */
fun opsExpertCurrentTask(expert: OpsExpert, projects: List<NetworkProject>): NetworkTask? {
    if (expert.accountId.isBlank()) return null
    val mine = projects.flatMap { project ->
        project.tasks
            .filter { it.assigneeAccountId == expert.accountId }
            .map { it to maxOf(it.startedAtMs, project.updatedAtMs) }
    }.filter { (task, _) ->
        task.status == NETWORK_TASK_RUNNING || task.status == NETWORK_TASK_PENDING
    }
    return mine.sortedWith(
        compareBy<Pair<NetworkTask, Long>> { if (it.first.status == NETWORK_TASK_RUNNING) 0 else 1 }
            .thenByDescending { it.second }
    ).firstOrNull()?.first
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
