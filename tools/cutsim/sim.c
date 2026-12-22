// in: hdr[8]=x0 y0 res W H nmove ; moves: rapid(0/1) x y z tan tipR R  -> out: cut depth float grid; stdout: worst rapid hits
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
int main(int c,char**v){FILE*f=fopen(v[1],"rb");double h[8];if(!fread(h,8,8,f))return 1;double x0=h[0],y0=h[1],res=h[2];int W=h[3],H=h[4],n=h[5];
 double*m=malloc(56L*n);if(!fread(m,56,n,f))return 1;fclose(f);float*cut=calloc(W*H,4);
 double worst=0,wx=0,wy=0,wz=0;int hits=0,wm=0;
 for(int k=1;k<n;k++){double*a=m+7*(k-1),*b=m+7*k;int rap=b[0]>0;double tn=b[4],tr=b[5],R=b[6],hit=0,hx=0,hy=0,hz=0;
  double L=hypot(b[1]-a[1],b[2]-a[2]);int s=ceil(fmax(L/(res*.7),fabs(b[3]-a[3])/.2))+1;
  if(a[3]>=0&&b[3]>=0)continue;
  for(int q=0;q<=s;q++){double t=(double)q/s,x=a[1]+t*(b[1]-a[1]),y=a[2]+t*(b[2]-a[2]),d=-(a[3]+t*(b[3]-a[3]));if(d<=0)continue;
   int ball=tr<0;double br=fabs(tr),ca=cos(atan(tn)),sa=sin(atan(tn)),te=ball?br*(1-sa)/ca:tr;double r=tn>0?fmin(R,te+d*tn):R;if(ball&&d<br*(1-sa))r=sqrt(fmax(0,2*br*d-d*d));int i0=fmax(0,(x-r-x0)/res),i1=fmin(W-1,(x+r-x0)/res+1),j0=fmax(0,(y-r-y0)/res),j1=fmin(H-1,(y+r-y0)/res+1);
   for(int j=j0;j<=j1;j++)for(int i=i0;i<=i1;i++){double e=hypot(x0+i*res-x,y0+j*res-y);if(e>r-(rap?res*1.5:0))continue;double z=tn>0?(ball?(e<br*ca?d-br+sqrt(br*br-e*e):d-(e-te)/tn):(e<=tr?d:d-(e-tr)/tn)):d;float*p=cut+j*W+i;
    if(z>*p){if(rap&&z-*p>hit){hit=z-*p;hx=x;hy=y;hz=-d;}*p=z;}}}
  if(rap&&hit>.15){hits++;if(hit>worst){worst=hit;wx=hx;wy=hy;wz=hz;wm=k;}}}
 printf("%d %.2f %.1f %.1f %.1f %d\n",hits,worst,wx,wy,wz,wm);
 f=fopen(v[2],"wb");fwrite(cut,4,W*H,f);fclose(f);}
