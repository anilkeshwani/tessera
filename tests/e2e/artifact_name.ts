/** Makes a screenshot or attachment name safe for the artifact upload, which rejects " : < > | * ? and line breaks. */
export function artifactName(name: string): string {
  return name.replace(/["':<>|*?\r\n\\]+/g, '-');
}
