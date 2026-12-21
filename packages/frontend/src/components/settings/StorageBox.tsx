import { Box } from '@pi-aggregator/design/components';
import { useQuery } from '@tanstack/react-query';
import { fetchUsage } from '#/lib/api';
import { formatBytes } from '#/lib/utils';

/** What this account keeps on the server, per machine. */
export function StorageBox() {
  const usage = useQuery({ queryKey: ['usage'], queryFn: fetchUsage });
  const hosts = [...(usage.data?.hosts ?? [])].sort(
    (a, b) => b.bytes - a.bytes,
  );
  return (
    <Box>
      <Box.Header title="storage" uppercase />
      <p className="text-muted text-sm mb-2">
        Mirrored transcripts, images and files on the server. pi's own session
        files on your machines are not counted.
      </p>
      {usage.error && <p className="text-red">{usage.error.message}</p>}
      {usage.data && (
        <table className="w-full text-sm">
          <tbody>
            {hosts.map((h) => (
              <tr key={h.id} className="border-b border-muted/30">
                <td className="py-1 pr-2">
                  {h.name}
                  {h.revoked && <span className="text-muted"> · revoked</span>}
                </td>
                <td className="py-1 pr-2 text-right text-muted tabular-nums">
                  {h.sessions} {h.sessions === 1 ? 'session' : 'sessions'}
                </td>
                <td className="py-1 text-right tabular-nums w-24">
                  {formatBytes(h.bytes)}
                </td>
              </tr>
            ))}
            <tr>
              <td className="pt-1.5 font-bold" colSpan={2}>
                total on disk
              </td>
              <td
                className="pt-1.5 text-right tabular-nums font-bold"
                title="the account's database and files, with indexes"
              >
                {formatBytes(usage.data.total)}
              </td>
            </tr>
          </tbody>
        </table>
      )}
    </Box>
  );
}
