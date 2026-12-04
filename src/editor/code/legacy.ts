import type { StreamParser } from '@codemirror/language';

export const makefile: StreamParser<null> = {
  startState: () => null,
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match(/^#.*/)) return 'comment';
    if (stream.match(/^\$\([^)]+\)|^\$[@<^?*%+|]/)) return 'variableName';
    if (stream.match(/^(?:include|ifeq|ifneq|ifdef|ifndef|else|endif|define|endef|export|override|unexport|vpath)\b/)) return 'keyword';
    if (stream.sol() && stream.match(/^[\w./%$()-]+(?=\s*:)/)) return 'variableName.definition';
    if (stream.match(/^[A-Za-z_]\w*(?=\s*[:?+!]?=)/)) return 'propertyName';
    if (stream.match(/^"(?:[^"\\]|\\.)*"|^'(?:[^'\\]|\\.)*'/)) return 'string';
    if (stream.match(/^[:?+!]?=|^[:;]/)) return 'operator';
    stream.next();
    return null;
  },
};

export const bibtex: StreamParser<null> = {
  startState: () => null,
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match(/^%.*/)) return 'comment';
    if (stream.match(/^@[\w-]+/)) return 'keyword';
    if (stream.match(/^[\w-]+(?=\s*=)/)) return 'propertyName';
    if (stream.match(/^"(?:[^"\\]|\\.)*"/)) return 'string';
    if (stream.match(/^\d+\b/)) return 'number';
    if (stream.match(/^[{},=]/)) return 'punctuation';
    stream.next();
    return null;
  },
};
