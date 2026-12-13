// Host Mac banners and click handling through the system script runner.
import { execFile } from "node:child_process";

// osascript owns the delegate until activation or expiry. Pass data as argv, never as JavaScript source.
const script = `const framework = 'Cocoa'
ObjC.import(framework)
function run(args) {
  const center = $.NSUserNotificationCenter.defaultUserNotificationCenter
  const note = $.NSUserNotification.alloc.init
  note.title = args[0]
  note.informativeText = args[1]
  let opened = false
  let delivered = false
  ObjC.registerSubclass({name:'PivotDelegate', methods:{
    'userNotificationCenter:didDeliverNotification:': {types:['void',['id','id']], implementation:function(){ delivered = true }},
    'userNotificationCenter:didActivateNotification:': {types:['void',['id','id']], implementation:function(){ opened = true }}
  }})
  const delegate = $.PivotDelegate.alloc.init
  center.delegate = delegate
  center.deliverNotification(note)
  const start = Date.now()
  while (!opened && Date.now() - start < (delivered ? 300000 : 5000)) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.25))
  }
  center.removeDeliveredNotification(note)
  if (opened) $.NSWorkspace.sharedWorkspace.openURL($.NSURL.URLWithString(args[2]))
  else if (!delivered) throw Error('Notification unavailable')
}`;

/** Keep activation local to this host and release the delegate when the source stops. */
export async function desktop(title: string, body: string, path: string, port: number | undefined, signal: AbortSignal): Promise<void> {
  if (process.platform !== "darwin" || !port) throw new Error("Desktop unavailable");
  await new Promise<void>((resolve, reject) => {
    execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", script, "--", title, body, `http://127.0.0.1:${port}/${path}`],
      { signal, timeout: 310000 }, (error) => error ? reject(error) : resolve());
  });
}
