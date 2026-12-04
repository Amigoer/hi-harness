export const scheduleCreatedMigration = {
  version: 36,
  name: 'schedule-created',
  sql: `
    CREATE INDEX records_schedule_created ON records (
      tenant, account, agent, json_extract(value, '$.ownerPrincipalId'),
      json_extract(value, '$.createdAt') DESC, id DESC
    ) WHERE collection='schedules' AND coalesce(json_extract(value, '$.deleted'), 0)=0;
  `,
} as const;
