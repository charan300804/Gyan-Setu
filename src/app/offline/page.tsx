import Link from 'next/link';
import { WifiOff, BookOpen, Trophy, Home } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';

export default function OfflineFallbackPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md shadow-xl">
        <CardHeader className="text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-amber-100 text-amber-700">
            <WifiOff className="h-7 w-7" />
          </div>
          <CardTitle className="font-headline text-2xl">You are currently offline</CardTitle>
          <CardDescription>
            Your progress and quiz attempts are saved locally on this device and will automatically sync when your internet connection returns.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm text-muted-foreground">
          <p>You can still continue with cached lessons and quizzes below:</p>
        </CardContent>
        <CardFooter className="flex flex-col gap-2">
          <Button asChild className="w-full">
            <Link href="/student/courses">
              <BookOpen className="mr-2 h-4 w-4" />
              Open Cached Courses
            </Link>
          </Button>
          <Button asChild variant="outline" className="w-full">
            <Link href="/student/quiz">
              <Trophy className="mr-2 h-4 w-4" />
              Take Offline Quiz
            </Link>
          </Button>
          <Button asChild variant="ghost" className="w-full">
            <Link href="/">
              <Home className="mr-2 h-4 w-4" />
              Back to Home
            </Link>
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
