// The statements that upgrade a database already running the first lifecycle migration
// (tests/access-provisioning/fixtures/access_provisioning_lifecycle.v1.sql): the check
// constraint swap and the trigger function, cut verbatim from the current migration.
// Production received exactly this text; the members_main trigger is not re-issued.

const between = (sql, start, end) => {
  const from = sql.indexOf(start)
  if (from === -1) throw new Error(`Missing in migration: ${start}`)
  const to = sql.indexOf(end, from + start.length)
  if (to === -1) throw new Error(`Unterminated after: ${start}`)
  return sql.slice(from, to + end.length)
}

export function upgradeStatements(migrationSql) {
  const sql = migrationSql.replace(/\r\n/g, '\n')
  const constraintSwap = between(sql, '-- Upgrade from the first version', '\nend\n$$;')
  const triggerFunction = between(
    sql,
    'create or replace function public.queue_access_provisioning_member_event()',
    '\n$$;',
  )
  return `begin;\n\n${constraintSwap}\n\n${triggerFunction}\n\ncommit;\n`
}
