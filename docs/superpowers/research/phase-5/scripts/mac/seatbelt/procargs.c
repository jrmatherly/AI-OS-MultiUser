// Prints whether process <pid>'s environment, which should hold CANARYPROBE=1, can be read. The target must be a program of
// your own: macOS hides the environment of its own programs, sleep among them.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/sysctl.h>
#include <errno.h>
#include <libproc.h>
int main(int c,char**v){int pid=atoi(v[1]);int m[3]={CTL_KERN,KERN_PROCARGS2,pid};static char b[1<<20];size_t n=sizeof b;int r=sysctl(m,3,b,&n,0,0);int hit=0;if(!r)for(size_t i=0;i+12<n;i++)if(!memcmp(b+i,"CANARYPROBE=",12))hit=1;printf("procargs2 r=%d errno=%d canary=%d; ",r,r?errno:0,hit);
int l[4]={CTL_KERN,KERN_PROC,KERN_PROC_ALL,0};n=0;r=sysctl(l,3,0,&n,0,0);printf("proclist r=%d n=%zu; ",r,n);char path[4096];int q=proc_pidpath(pid,path,4096);printf("pidpath=%d; ",q);int nc;size_t s=sizeof nc;r=sysctlbyname("hw.ncpu",&nc,&s,0,0);printf("ncpu r=%d\n",r);return 0;}
