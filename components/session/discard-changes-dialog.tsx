'use client';

import { type ReactElement, useState } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';

type Props = {
  onDiscard: () => void;
} & (
  | { path: string; reload?: boolean; children: ReactElement }
  | { open: boolean; onCancel: () => void }
);

export function DiscardChangesDialog(props: Props) {
  const [open, setOpen] = useState(false);
  const leaving = 'onCancel' in props;
  const action = leaving ? 'leave' : props.reload ? 'reload' : 'close';
  return (
    <AlertDialog
      open={leaving ? props.open : open}
      onOpenChange={leaving ? props.onCancel : setOpen}
    >
      {!leaving && <AlertDialogTrigger render={props.children} />}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            {leaving
              ? 'Leaving this session will discard your unsaved file edits.'
              : props.reload
                ? `Reloading ${props.path} will replace your edits with the version on the machine.`
                : `Closing ${props.path} will discard your edits.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              setOpen(false);
              props.onDiscard();
            }}
          >
            Discard and {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
