import { openExternalUrl } from '@/core/urls';

export function InstallLink(props: { url: string }) {
  return (
    <a class="external-link ag-link" href={props.url} onClick={(e) => { e.preventDefault(); openExternalUrl(props.url); }}>{props.url}</a>
  );
}
