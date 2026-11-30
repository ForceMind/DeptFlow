import { addDays, mondayOf, todayInShanghai } from "../../work-week";
import { transaction } from "../db";
import { orgRole } from "./service";

export async function dashboard(actor: string, org: string) {
  const today = todayInShanghai();
  const weekStart = mondayOf(today);
  return transaction(async (db) => {
    const role = await orgRole(db, org, actor);
    const result = await db.query(
      `SELECT w.id,w.name,
        CASE WHEN $3='admin' THEN 'admin' ELSE wm.role END AS access,
        projects.total AS projects, tasks.total AS tasks, tasks.done AS "doneTasks",
        milestones.overdue AS "overdueMilestones", milestones.due AS "dueMilestones",
        plan.total AS "plannedTasks", plan.done AS "donePlannedTasks"
      FROM workspaces w LEFT JOIN workspace_members wm
        ON (wm.organization_id,wm.workspace_id)=(w.organization_id,w.id) AND wm.user_id=$2
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS total FROM projects p
        WHERE p.organization_id=w.organization_id AND p.workspace_id=w.id AND p.deleted_at IS NULL
      ) projects
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS total, count(*) FILTER (WHERE t.status='已完成')::int AS done
        FROM tasks t
        WHERE t.organization_id=w.organization_id AND t.workspace_id=w.id AND t.deleted_at IS NULL
      ) tasks
      CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE m.due_on<$4)::int AS overdue,
          count(*) FILTER (WHERE m.due_on BETWEEN $4 AND $6)::int AS due
        FROM milestones m
        WHERE m.organization_id=w.organization_id AND m.workspace_id=w.id AND m.deleted_at IS NULL AND m.status<>'已完成'
      ) milestones
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS total, count(*) FILTER (WHERE t.status='已完成')::int AS done
        FROM weekly_plan_items pi JOIN tasks t
          ON (t.organization_id,t.workspace_id,t.id)=(pi.organization_id,pi.workspace_id,pi.task_id)
        WHERE pi.organization_id=w.organization_id AND pi.workspace_id=w.id AND pi.week_start=$5
          AND pi.deleted_at IS NULL AND t.deleted_at IS NULL
      ) plan
      WHERE w.organization_id=$1 AND w.deleted_at IS NULL AND ($3='admin' OR wm.user_id IS NOT NULL)
      ORDER BY w.name,w.id`,
      [org, actor, role, today, weekStart, addDays(weekStart, 6)],
    );
    return { today, weekStart, items: result.rows };
  });
}
