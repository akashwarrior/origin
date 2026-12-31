import { toast } from 'sonner';

export async function copyText(text: string, success: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(success);
  } catch {
    toast.error('Couldn’t copy to clipboard');
  }
}
