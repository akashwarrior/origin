import {
  FileCodeIcon,
  FileIcon,
  FileJsonIcon,
  FileTextIcon,
  ImageIcon,
} from '@/components/common/contour';
import { imageMediaType } from '@/lib/assets';

const CODE =
  /\.(m?[jt]sx?|c[jt]s|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sh|bash|zsh|sql|css|scss|html|vue|svelte|ya?ml|toml|prisma)$/i;

export function FileTypeIcon({
  path,
  className,
}: {
  path: string;
  className?: string;
}) {
  if (imageMediaType(path)) {
    return <ImageIcon className={className} />;
  }
  if (/\.json5?$/i.test(path)) {
    return <FileJsonIcon className={className} />;
  }
  if (/\.(md|mdx|txt|rst)$/i.test(path)) {
    return <FileTextIcon className={className} />;
  }
  if (CODE.test(path)) {
    return <FileCodeIcon className={className} />;
  }
  return <FileIcon className={className} />;
}
