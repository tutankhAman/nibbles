export const workspace = "/workspace";
export const projectDir = `${workspace}/test`;

export function workspaceMount(user: string) {
  const [uid, gid] = user === "node" ? ["1000", "1000"] : user.split(":");
  return `${workspace}:rw,nosuid,nodev,size=768m,mode=0700,uid=${uid},gid=${gid}`;
}
