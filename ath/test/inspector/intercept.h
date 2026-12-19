// Register only for the test process. Even a bad captured URL must never go out on the network.
static NSTask *reader;
static NSFileHandle *inputPipe,*resultPipe;
static NSMutableData *pending;
static NSData *readPacket(NSInteger length) {
 while (true) {
   NSUInteger n=length;
   if(length<0){
     NSRange delim=[pending rangeOfData:[NSData dataWithBytes:"\n" length:1] options:0 range:NSMakeRange(0,pending.length)];
     if(delim.location!=NSNotFound)n=delim.location+1;
   }
   if(n<=pending.length){
     NSData *part=[pending subdataWithRange:NSMakeRange(0,n)];
     [pending replaceBytesInRange:NSMakeRange(0,n) withBytes:NULL length:0];return part;
   }
   NSData *chunk=[resultPipe availableData];
   if(!chunk.length)return nil;
   [pending appendData:chunk];
 }
}
@interface LocalProtocol : NSURLProtocol
@end
@implementation LocalProtocol
+ (BOOL)canInitWithRequest:(NSURLRequest *)req {return [@[@"http",@"https"] containsObject:req.URL.scheme];}
+ (NSURLRequest *)canonicalRequestForRequest:(NSURLRequest *)request {return request;}
- (void)stopLoading {}
- (void)startLoading {
 @autoreleasepool {
   NSURLRequest *r=self.request;
   NSDictionary *desc=@{@"url":r.URL.absoluteString,@"method":r.HTTPMethod,@"headers":r.allHTTPHeaderFields?:@{}};
   NSMutableData *packet=[[NSJSONSerialization dataWithJSONObject:desc options:0 error:nil]mutableCopy];
   [packet appendBytes:"\n" length:1];
   NSDictionary *meta=nil;NSData *data=nil;
   @synchronized(reader){
     [inputPipe writeData:packet];
     NSData *line=readPacket(-1);
     if(line){
       meta=[NSJSONSerialization JSONObjectWithData:line options:0 error:nil];
       if(meta)data=readPacket([meta[@"len"]integerValue]);
     }
   }
   if(!data){
     [self.client URLProtocol:self didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorCannotConnectToHost userInfo:nil]];return;
   }
   NSHTTPURLResponse *res=[[NSHTTPURLResponse alloc]initWithURL:r.URL statusCode:[meta[@"status"]integerValue] HTTPVersion:@"HTTP/1.1" headerFields:meta[@"headers"]];
   if(getenv("ATH_TRACE_TEST"))fprintf(stderr,"%s %s %ld %lu\n",r.HTTPMethod.UTF8String,
       [r.URL.path componentsSeparatedByString:@"/"].count>=6?[r.URL.path componentsSeparatedByString:@"/"][5].UTF8String:"root",
       (long)res.statusCode,(unsigned long)data.length);
   [self.client URLProtocol:self didReceiveResponse:res cacheStoragePolicy:NSURLCacheStorageNotAllowed];
   if(data.length)[self.client URLProtocol:self didLoadData:data];
   [self.client URLProtocolDidFinishLoading:self];
 }
}
@end
static NSURL *startPipe(int argc,char **argv) {
 reader=[NSTask new];
 reader.launchPath=[NSString stringWithUTF8String:argv[5]];
 NSMutableArray *args=[NSMutableArray arrayWithObjects:@"--no-install",[NSString stringWithUTF8String:argv[6]],[NSString stringWithUTF8String:argv[1]],nil];
 for(int i=7;i<argc;i++)[args addObject:[NSString stringWithUTF8String:argv[i]]];
 reader.arguments=args;
 NSPipe *in=[NSPipe pipe],*out=[NSPipe pipe];
 reader.standardInput=in;reader.standardOutput=out;
 inputPipe=[in.fileHandleForWriting retain];resultPipe=[out.fileHandleForReading retain];
 pending=[NSMutableData new];
 [reader launch];
 [NSURLProtocol registerClass:[LocalProtocol class]];
 return [NSURL URLWithString:@"http://127.0.0.1:8840/99999999999999999999999999999999/"];
}
static void endPipe(void){
 [NSURLProtocol unregisterClass:[LocalProtocol class]];
 @synchronized(reader){[inputPipe closeFile];}
 [reader waitUntilExit];
}
