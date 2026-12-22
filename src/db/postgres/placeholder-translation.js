function translateSqlitePlaceholders(sql, values = []) {
  if (typeof sql !== 'string') throw new TypeError('SQL must be a string');
  if (!Array.isArray(values)) throw new TypeError('SQL values must be an array');

  let output = '';
  let index = 0;
  let placeholderCount = 0;

  while (index < sql.length) {
    const character = sql[index];
    const next = sql[index + 1];

    if (character === "'") {
      const end = copyQuoted(sql, index, "'");
      output += end.text;
      index = end.index;
      continue;
    }

    if (character === '"') {
      const end = copyQuoted(sql, index, '"');
      output += end.text;
      index = end.index;
      continue;
    }

    if (character === '-' && next === '-') {
      const end = sql.indexOf('\n', index + 2);
      const commentEnd = end < 0 ? sql.length : end + 1;
      output += sql.slice(index, commentEnd);
      index = commentEnd;
      continue;
    }

    if (character === '/' && next === '*') {
      const end = copyBlockComment(sql, index);
      output += end.text;
      index = end.index;
      continue;
    }

    if (character === '$') {
      const delimiter = sql.slice(index).match(/^\$(?:[a-zA-Z_][a-zA-Z0-9_]*)?\$/);
      if (delimiter) {
        const close = sql.indexOf(delimiter[0], index + delimiter[0].length);
        if (close < 0) throw new SyntaxError('Unterminated dollar-quoted SQL string');
        const end = close + delimiter[0].length;
        output += sql.slice(index, end);
        index = end;
        continue;
      }
    }

    if (character === '?') {
      if (next === '?' || /\d/.test(next || '')) {
        throw new SyntaxError('Only unnumbered SQLite ? placeholders are supported');
      }
      placeholderCount += 1;
      output += `$${placeholderCount}`;
      index += 1;
      continue;
    }

    output += character;
    index += 1;
  }

  if (placeholderCount !== values.length) {
    throw new RangeError(`SQL has ${placeholderCount} placeholders but ${values.length} values were supplied`);
  }
  return output;
}

function copyQuoted(sql, start, quote) {
  let text = quote;
  let index = start + 1;
  while (index < sql.length) {
    const character = sql[index];
    text += character;
    index += 1;
    if (character === quote) {
      if (sql[index] === quote) {
        text += quote;
        index += 1;
      } else {
        return { text, index };
      }
    }
  }
  throw new SyntaxError('Unterminated quoted SQL value');
}

function copyBlockComment(sql, start) {
  let depth = 1;
  let index = start + 2;
  while (index < sql.length && depth > 0) {
    if (sql[index] === '/' && sql[index + 1] === '*') {
      depth += 1;
      index += 2;
    } else if (sql[index] === '*' && sql[index + 1] === '/') {
      depth -= 1;
      index += 2;
    } else {
      index += 1;
    }
  }
  if (depth !== 0) throw new SyntaxError('Unterminated SQL block comment');
  return { text: sql.slice(start, index), index };
}

module.exports = { translateSqlitePlaceholders };
