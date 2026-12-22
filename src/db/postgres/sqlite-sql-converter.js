function translatePostgresSql(sql) {
  let converted = String(sql || '');

  converted = converted.replace(/\bCOLLATE\s+NOCASE\b/gi, '');
  converted = converted.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, 'INSERT INTO');
  converted = converted.replace(/;\s*$/g, '');

  converted = converted.replace(/\bstrftime\s*\(\s*'%Y-%m-%dT%H:%M:%SZ'\s*,\s*'now'\s*\)/gi,
    "(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'))");
  converted = converted.replace(/\bstrftime\s*\(\s*'%Y-%m-%d'\s*,\s*'now'\s*\)/gi,
    "(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD'))");
  converted = converted.replace(/\bdatetime\s*\(\s*'now'\s*\)/gi, 'now()');
  converted = converted.replace(/\bdatetime\s*\(([^)]+)\)/gi, '(_UTC_TIMESTAMP$1)');
  converted = converted.replace(/\bdate\s*\(([^)]+)\)/gi, '((_UTC_TIMESTAMP$1)::date)');
  converted = converted.replace(/\bjulianday\s*\(([^)]+)\)\s*-\s*julianday\s*\(([^)]+)\)/gi,
    '(EXTRACT(EPOCH FROM (_UTC_TIMESTAMP$1 - _UTC_TIMESTAMP$2)) / 86400)');
  converted = converted.replace(/_UTC_TIMESTAMP([A-Za-z_?]+)/g, '($1::timestamptz)');
  converted = converted.replace(/_UTC_TIMESTAMP/gi, '');
  converted = converted.replace(/\bLIMIT\s+\?/gi, 'LIMIT $n');

  if (/^INSERT\s+INTO\b/i.test(converted.trim()) && !/\bON\s+CONFLICT\b/i.test(converted)) {
    const ignoreHint = String(sql).match(/INSERT\s+OR\s+IGNORE/i);
    if (ignoreHint) converted += ' ON CONFLICT DO NOTHING';
  }
  return converted;
}

function convertLimitPlaceholders(sql, parameterCount) {
  let index = 0;
  let converted = String(sql).replace(/$/g, '');
  converted = converted.replace(/\$n/g, () => `$${parameterCount + 1 + index++}`);
  return converted;
}

module.exports = { translatePostgresSql, convertLimitPlaceholders };
