export interface ClosableResource {
  name: string;
  close: () => Promise<unknown>;
}

export async function closeResources(
  resources: ClosableResource[],
  onError: (name: string, error: unknown) => void,
): Promise<boolean> {
  let successful = true;

  for (const resource of resources) {
    try {
      await resource.close();
    } catch (error) {
      successful = false;
      onError(resource.name, error);
    }
  }

  return successful;
}
