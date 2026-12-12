'use client';

import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  RefreshCw,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useOfflineSync } from './offline-sync-provider';
import { cn } from '@/lib/utils';

export function OfflineStatusIndicator() {
  const {
    isOnline,
    isSyncing,
    swRegistered,
    pendingCount,
    conflictCount,
    conflicts,
    lastSyncedAt,
    lastError,
    syncNow,
    clearConflicts,
  } = useOfflineSync();

  const statusLabel = !isOnline
    ? 'Offline'
    : isSyncing
      ? 'Syncing...'
      : pendingCount > 0
        ? `${pendingCount} Pending`
        : 'Synced';

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={cn(
            'h-8 gap-1.5 rounded-full px-3 text-xs font-medium',
            !isOnline && 'border-amber-500/50 bg-amber-50 text-amber-800 hover:bg-amber-100',
            isOnline &&
              pendingCount === 0 &&
              conflictCount === 0 &&
              'border-emerald-500/40 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100/70'
          )}
          aria-label={`Sync status: ${statusLabel}`}
        >
          {!isOnline ? (
            <WifiOff className="h-3.5 w-3.5" />
          ) : isSyncing ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          ) : pendingCount > 0 ? (
            <CloudOff className="h-3.5 w-3.5 text-amber-600" />
          ) : (
            <Wifi className="h-3.5 w-3.5 text-emerald-600" />
          )}
          <span className="hidden sm:inline">{statusLabel}</span>
          {pendingCount > 0 && (
            <Badge variant="secondary" className="ml-0.5 h-4 px-1 text-[10px]">
              {pendingCount}
            </Badge>
          )}
          {conflictCount > 0 && (
            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" aria-label="Conflicts resolved" />
          )}
        </Button>
      </PopoverTrigger>

      <PopoverContent className="w-80 p-4" align="end">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              {isOnline ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              ) : (
                <WifiOff className="h-4 w-4 text-amber-600" />
              )}
              <span className="text-sm font-semibold">
                {isOnline ? 'Online & Ready' : 'Offline Mode Active'}
              </span>
            </div>
            <Badge variant={swRegistered ? 'secondary' : 'outline'} className="text-[10px]">
              {swRegistered ? 'SW Active' : 'SW Standby'}
            </Badge>
          </div>

          <p className="text-xs text-muted-foreground">
            {isOnline
              ? 'Changes are stored in IndexedDB first and synced automatically.'
              : 'Your progress is saved locally in IndexedDB and will sync automatically when you reconnect.'}
          </p>

          <div className="grid grid-cols-2 gap-2 rounded-md bg-muted/60 p-2.5 text-xs">
            <div>
              <span className="text-muted-foreground">Queued changes</span>
              <p className="font-semibold text-foreground">{pendingCount}</p>
            </div>
            <div>
              <span className="text-muted-foreground">Conflicts logged</span>
              <p className="font-semibold text-foreground">{conflictCount}</p>
            </div>
          </div>

          {lastSyncedAt && (
            <p className="text-[11px] text-muted-foreground">
              Last synced: {new Date(lastSyncedAt).toLocaleTimeString()}
            </p>
          )}

          {lastError && (
            <p className="rounded bg-destructive/10 p-2 text-[11px] text-destructive">
              Sync warning: {lastError}
            </p>
          )}

          <Button
            size="sm"
            className="w-full"
            onClick={() => void syncNow()}
            disabled={!isOnline || isSyncing}
          >
            <RefreshCw className={cn('mr-2 h-3.5 w-3.5', isSyncing && 'animate-spin')} />
            {isSyncing ? 'Syncing Queue...' : 'Sync Now'}
          </Button>

          {conflicts.length > 0 && (
            <>
              <Separator />
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold">Conflict Resolution Log</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-[11px]"
                    onClick={() => void clearConflicts()}
                  >
                    <Trash2 className="mr-1 h-3 w-3" />
                    Clear
                  </Button>
                </div>
                <ScrollArea className="max-h-40 pr-2">
                  <div className="space-y-2">
                    {conflicts.slice(0, 5).map((entry) => (
                      <div
                        key={entry.id}
                        className="rounded-md border bg-background p-2 text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium">{entry.entityId}</span>
                          <Badge variant="outline" className="text-[9px]">
                            {entry.strategy}
                          </Badge>
                        </div>
                        <p className="mt-1 text-muted-foreground">{entry.reason}</p>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              </div>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
