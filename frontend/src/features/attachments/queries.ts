import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import {
  listAttachments,
  listRecordAttachments,
  supersedeAttachment,
  uploadAttachment,
  type AttachmentListParams,
  type RecordType,
  type SupersedeAttachmentInput,
  type UploadAttachmentInput,
} from "./api";

export const attachmentKeys = {
  search: (params: AttachmentListParams) =>
    ["attachments", "search", params] as const,
  record: (recordType: RecordType, recordId: string, params: AttachmentListParams = {}) =>
    ["attachments", "record", recordType, recordId, params] as const,
  detail: (attachmentId: string) => ["attachments", "detail", attachmentId] as const,
};

export function attachmentSearchQueryOptions(params: AttachmentListParams) {
  return queryOptions({
    queryKey: attachmentKeys.search(params),
    queryFn: ({ signal }) => listAttachments(params, signal),
  });
}

export function recordAttachmentsQueryOptions(
  recordType: RecordType,
  recordId: string,
  params: AttachmentListParams = {},
) {
  return queryOptions({
    queryKey: attachmentKeys.record(recordType, recordId, params),
    queryFn: ({ signal }) => listRecordAttachments(recordType, recordId, params, signal),
    enabled: Boolean(recordType && recordId),
  });
}

export function useAttachmentSearch(params: AttachmentListParams) {
  return useQuery(attachmentSearchQueryOptions(params));
}

export function useRecordAttachments(
  recordType: RecordType,
  recordId: string,
  params: AttachmentListParams = {},
) {
  return useQuery(recordAttachmentsQueryOptions(recordType, recordId, params));
}

export function useUploadAttachment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UploadAttachmentInput) => uploadAttachment(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["attachments"] });
    },
  });
}

export function useSupersedeAttachment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { attachmentId: string } & SupersedeAttachmentInput) =>
      supersedeAttachment(input.attachmentId, {
        file: input.file,
        reason: input.reason,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["attachments"] });
    },
  });
}
