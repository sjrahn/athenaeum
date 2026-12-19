// Offline rendering test using the system WebView. Run against local test files only.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import "intercept.h"
@interface Console : NSObject
@end
@implementation Console
- (void)webView:(WebView *)view addMessageToConsole:(NSDictionary *)item {
 NSString *level=item[@"MessageLevel"]?:@"", *msg=item[@"message"]?:item[@"Message"]?:@"";
 if ([msg length])fprintf(stderr,"JS %s %.220s\n",[level UTF8String],[msg UTF8String]);
}
@end
static void run(double pause) {
 NSDate *until=[NSDate dateWithTimeIntervalSinceNow:pause];
 do {
  @autoreleasepool {[[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.008]];}
 } while(until.timeIntervalSinceNow>0);
}
static NSString *runJS(WebView *web,NSString *script) {
 return [web stringByEvaluatingJavaScriptFromString:script];
}
int main(int argc,char **argv){
 @autoreleasepool {
  if(argc<3)return 2;
  [NSApplication sharedApplication];
  NSRect frame=NSMakeRect(0,0,argc>3?atoi(argv[3]):1440,argc>4?atoi(argv[4]):940);
  WebView *web=[[WebView alloc]initWithFrame:frame frameName:nil groupName:nil];
  NSWindow *window=[[NSWindow alloc]initWithContentRect:frame styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  [window setContentView:web];
  Console *console=[Console new];web.UIDelegate=(id)console;
  web.shouldCloseWithWindow=NO;
  NSURL *src=[NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[1]]];
  BOOL live=argc>8;
  NSURL *base=live?startPipe(argc,argv):src;
  [[web mainFrame]loadData:[NSData dataWithContentsOfURL:src] MIMEType:@"text/html" textEncodingName:@"UTF-8" baseURL:base];
  NSDate *start=[NSDate date];
  while((web.isLoading||![runJS(web,@"document.documentElement.dataset.ready || ''") length])&&start.timeIntervalSinceNow>-24)run(.03);
  run(.17);
  NSString *state=runJS(web,@"document.documentElement.dataset.ready || 'loading'");
  fprintf(stderr,"loaded %.2fs %s\n",-start.timeIntervalSinceNow,state.UTF8String);
  if(![state isEqual:@"yes"]){NSString *why=runJS(web,@"document.querySelector('#boot')?.textContent || 'No DOM'");fprintf(stderr,"%.200s\n",why.UTF8String);}
  NSArray *list=[NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:[NSString stringWithUTF8String:argv[2]]] options:0 error:nil];
  for(NSDictionary *a in list){
   @autoreleasepool {
    if(a[@"js"]){
     NSString *s=runJS(web,a[@"js"]);
     if(s.length)printf("%.1800s\n",s.UTF8String);
     fflush(stdout);
    }
    if([a[@"barrier"] boolValue]&&fgetc(stdin)==EOF)return 4;
    run(a[@"wait"]?[a[@"wait"] doubleValue]:.055);
    if(a[@"snap"]){
      NSBitmapImageRep *im=[web bitmapImageRepForCachingDisplayInRect:frame];
      [web cacheDisplayInRect:frame toBitmapImageRep:im];
      [[im representationUsingType:NSBitmapImageFileTypePNG properties:@{}]writeToFile:a[@"snap"] atomically:YES];
    }
   }
  }
  if(live){[web stopLoading:nil];endPipe();}
  return ([state isEqual:@"yes"]||(!live&&[state isEqual:@"connect"]))?0:1;
 }
}
