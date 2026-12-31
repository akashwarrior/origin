export function isRepositorySegment(value: string) {
  return value !== '.' && value !== '..' && /^[a-zA-Z0-9._-]+$/.test(value);
}

export function isRepositoryName(value: string) {
  const [owner, repo, extra] = value.split('/');
  return (
    extra === undefined &&
    !!repo &&
    /^[a-zA-Z0-9-]+$/.test(owner) &&
    isRepositorySegment(repo)
  );
}
