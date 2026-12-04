export const PYTHON_CODE = 'def greet(name):\n    # A small example\n    return "Hello " + name * 2';
export const fenceContexts: Record<string, (fence: string) => string> = {
  top: fence => fence,
  list: fence => '- Example\n\n' + fence.split('\n').map(line => '  ' + line).join('\n'),
  quote: fence => fence.split('\n').map(line => '> ' + line).join('\n'),
  callout: fence => '> [!note] Example\n>\n' + fence.split('\n').map(line => '> ' + line).join('\n'),
  'quote in list': fence => '- Example\n\n' + fence.split('\n').map(line => '  > ' + line).join('\n'),
};
